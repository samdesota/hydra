import {mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {openStore} from './store.mjs';
import {createFactoryServer} from './http.mjs';
import {createCaptureService} from './capture.mjs';
import {createReviewService} from './reviews.mjs';
import {codexExecutable} from './codex-executable.mjs';
import {createSessionService} from './sessions.mjs';
import {createActionService} from './actions.mjs';
import {createCleanupService} from './cleanup.mjs';
import {createTaskInbox} from './task-inbox.mjs';
import {dataDirectory} from './paths.mjs';

export async function start(dispose = async () => {}) {
  const lock = path.join(dataDirectory, '.writer-lock');
  await mkdir(dataDirectory, {recursive: true});
  try {await mkdir(lock);} catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const pid = Number(await readFile(path.join(lock, 'pid'), 'utf8'));
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid Factory database lock.');
    try {process.kill(pid, 0); throw new Error('Factory is already using this database.');}
    catch (check) {if (check.code !== 'ESRCH') throw check;}
    await rm(lock, {recursive: true}); await mkdir(lock);
  }
  await writeFile(path.join(lock, 'pid'), String(process.pid));
  let store, sessionService, reviewService, actionService, cleanupService, taskInbox;
  try {
    store = await openStore(dataDirectory);
    reviewService = await createReviewService(store, dataDirectory, {executable: await codexExecutable(), startPaused: true, onMerged: taskId => sessionService.merged(taskId)});
    sessionService = await createSessionService(store, dataDirectory, {reviewService});
    reviewService.start();
    actionService = createActionService(store);
    taskInbox = createTaskInbox(store, dataDirectory);
    cleanupService = createCleanupService(store, dataDirectory, {busy: async (task, sessions) => sessions.some(session => actionService.running(session.id))});
    const server = createFactoryServer(store, {captureService: createCaptureService(store, dataDirectory), sessionService, reviewService, actionService});
    await new Promise((resolve, reject) => {server.once('error', reject); server.listen(Number(process.env.FACTORY_PORT || 4310), '127.0.0.1', resolve);});
    console.log(`Factory: http://127.0.0.1:${server.address().port}`);
    console.log(`Data: ${dataDirectory}`);
    let stopping = false;
    const stop = async () => {
      if (stopping) return; stopping = true;
      server.disconnectTerminals();
      await cleanupService.close();
      await taskInbox.close();
      await actionService.close();
      await sessionService.close();
      await reviewService.close();
      server.close(); server.closeAllConnections();
      await dispose(); await store.close(); await rm(lock, {recursive: true}); process.exit(0);
    };
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void stop());
    return server;
  } catch (error) {await cleanupService?.close(); await taskInbox?.close(); await actionService?.close(); await sessionService?.close(); await reviewService?.close(); await store?.close(); await rm(lock, {recursive: true}); await dispose(); throw error;}
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await start();
