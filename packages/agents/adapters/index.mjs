import {codexAdapter} from './codex.mjs';
import {anthropicAdapter} from './anthropic.mjs';
import {openAdapter} from './open.mjs';
export const adapters = {
  codex: codexAdapter(async options => {
    const {Codex} = await import('@openai/codex-sdk');
    return new Codex({...options, ...(process.env.HYDRA_CODEX_BIN ? {codexPathOverride: process.env.HYDRA_CODEX_BIN} : {})});
  }),
  anthropic: anthropicAdapter(options => {
    // Lazy loading keeps a missing provider installation from hiding history.
    return (async function* () {const {query} = await import('@anthropic-ai/claude-agent-sdk'); yield* query(options);})();
  }),
  open: openAdapter(),
};
