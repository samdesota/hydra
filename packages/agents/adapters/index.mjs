import {codexAdapter} from './codex.mjs';
import {anthropicAdapter} from './anthropic.mjs';
import {openAdapter} from './open.mjs';
import {claudeQuery} from '../server/runtimes.mjs';
export const adapters = {
  codex: codexAdapter(),
  anthropic: anthropicAdapter(options => {
    // Lazy loading keeps a missing provider installation from hiding history.
    return (async function* () {const query = await claudeQuery(); yield* query(options);})();
  }),
  open: openAdapter(),
};
