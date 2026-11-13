import headless from '@xterm/headless';
import serialize from '@xterm/addon-serialize';

// Agent TUIs repaint constantly, so a raw log is mostly redundant redraws.
// A headless terminal replays the log on the server and a newly attached
// client receives only the resulting screen and recent scrollback.
export const SNAPSHOT_SCROLLBACK = 10000;
const FINGERPRINT = 64;

export function createTerminalMirror() {
  let terminal, addon, position = 0, fingerprint = '', queue = Promise.resolve();
  function reset(cols, rows) {
    terminal?.dispose();
    terminal = new headless.Terminal({cols, rows, scrollback: SNAPSHOT_SCROLLBACK, allowProposedApi: true});
    addon = new serialize.SerializeAddon(); terminal.loadAddon(addon);
    position = 0; fingerprint = '';
  }
  async function snapshot({log, cols, rows}) {
    const end = log.length;
    // Rebuild if the log no longer extends what was already replayed.
    if (!terminal || end < position || log.slice(Math.max(0, position - FINGERPRINT), position) !== fingerprint) reset(cols, rows);
    else if (terminal.cols !== cols || terminal.rows !== rows) terminal.resize(cols, rows);
    if (position < end) await new Promise(resolve => terminal.write(log.slice(position, end), resolve));
    position = end; fingerprint = log.slice(Math.max(0, end - FINGERPRINT), end);
    return {data: addon.serialize({scrollback: SNAPSHOT_SCROLLBACK}), offset: end, cols, rows};
  }
  return {
    snapshot(entry) {const result = queue.then(() => snapshot(entry)); queue = result.catch(() => {}); return result;},
    dispose() {queue = queue.then(() => {terminal?.dispose(); terminal = undefined;});},
  };
}
