// Opt-in live verification of production service + adapters + real app builder.
import assert from 'node:assert/strict';
import {mkdir, writeFile, readFile, mkdtemp} from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {openStore, turns, sessions} from '../../server/store.mjs';
import {createService} from '../../server/service.mjs';
import {adapters} from '../../adapters/index.mjs';
import {createAppTools} from '../../../app-kit/server/agent-tools.mjs';
import {createAppService} from '../../../app-kit/server/service.ts';
const provider = process.argv[2]; assert.ok(['codex', 'anthropic'].includes(provider));
const directory = path.resolve(`.logs/apps-live-${provider}-${Date.now()}`); await mkdir(directory, {recursive: true});
const store = await openStore(directory), apps = await createAppService(path.join(directory, 'apps'));
const builder = createAppTools({directory: path.join(directory, 'apps'), kitDirectory: fileURLToPath(new URL('../../../app-kit', import.meta.url)), apps, workspaceDirectory: await mkdtemp('/tmp/hydra-native-apps-')});
const service = await createService(store, adapters, undefined, undefined, undefined, undefined, [builder]);
const sessionId = randomUUID(), id = randomUUID();
let timer;
try {
  const done = new Promise((resolve, reject) => {
    let checking = false;
    const check = async () => {
      if (checking) return; checking = true;
      try {const turn = await store.get(turns, id); if (turn && turn.status !== 'running') resolve(turn);}
      catch (error) {reject(error);} finally {checking = false;}
    };
    service.notifications.on(sessionId, check);
    timer = setTimeout(() => reject(new Error('Live app task timed out')), 300000);
  });
  await service.create({sessionId, id, provider, model: '', folders: [], prompt: 'Load the apps toolset. Create an app with slug proof and name Proof Notebook. Use your NATIVE file tools (Codex apply_patch, Claude Read/Edit/Write) in the returned working directory to change the subtitle in main.tsx from "A little space for your next big idea." to "Native editing works." Read files as needed. Then validate, preview, and apply this app using the App Kit tools. Report the installation ID. Do not run commands, launch a browser, or install dependencies. Whenever a tool requests a handoff, end the internal turn as instructed; Hydra continues automatically. Never use apps_read or apps_write: they do not exist.'});
  const turn = await done; assert.equal(turn.status, 'completed', turn.error);
  const loaded = await store.checkpoint(sessionId + '-toolsets'); assert.deepEqual(loaded, ['apps']);
  const record = (await apps.request({type: 'list'}))[0]; assert.ok(record?.id);
  const context = builder.context(sessionId, new AbortController().signal);
  const [folder] = await context.workspaceFolders();
  assert.match(await readFile(path.join(folder, 'main.tsx'), 'utf8'), /Native editing works/);
  const work = await store.listWork(id);
  assert.ok(work.some(item => item.text.includes('apps_apply')));
  assert.ok(work.some(item => item.text.includes('apps_validate')));
  assert.ok(work.some(item => /apply_patch|Edit|Write|Changed \d+ files/.test(item.text)), 'Provider used native editing tools');
  assert.ok(!work.some(item => item.text === 'READY'));
  assert.equal((await store.listTurns(sessionId)).length, 1);
  const summary = {provider, passed: true, sessionId, resumeId: (await store.get(sessions, sessionId)).resumeId, installationId: record.id, final: turn.final, tools: work.filter(item => item.kind === 'tool').map(item => item.text), directory};
  await writeFile(path.join(directory, 'result.json'), JSON.stringify(summary, null, 2)); console.log(JSON.stringify(summary, null, 2));
} finally {clearTimeout(timer); await service.close(); await apps.close(); await store.close();}
