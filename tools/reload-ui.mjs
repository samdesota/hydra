import {createWriteStream} from 'node:fs';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {CDP, until} from './cdp.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const log = createWriteStream(path.join(root, '.logs/ui-reload.jsonl'), {flags: 'a'});
const [port, endpoint] = (await readFile(path.join(root, '.local/profile/DevToolsActivePort'), 'utf8')).trim().split('\n');
const cdp = await CDP.open(`ws://127.0.0.1:${port}${endpoint}`, log);
try {
  const {targetInfos} = await cdp.send('Target.getTargets');
  const shells = targetInfos.filter(info => info.type !== 'tab' && info.url.startsWith('chrome://webui-browser'));
  if (!shells.length) throw new Error('No Hydra shell found');
  for (const info of shells) {
    const session = await cdp.attach(info.targetId);
    const previous = await cdp.evaluate(session, 'performance.timeOrigin');
    const start = performance.now();
    await cdp.send('Page.reload', {}, session);
    await until('reloaded shell', () => cdp.evaluate(session,
      `!!window.hydra && performance.timeOrigin !== ${previous}`));
    const duration = Math.round(performance.now() - start);
    log.write(JSON.stringify({event: 'reload-complete', duration_ms: duration}) + '\n');
    console.log(`Reloaded shell in ${duration} ms`);
  }
} finally {
  cdp.socket.close();
  log.end();
}
