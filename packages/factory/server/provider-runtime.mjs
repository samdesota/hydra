import {createAgentRuntime as codexRuntime} from './agent-runtime.mjs';
import {createClaudeRuntime} from './claude-runtime.mjs';
export function createAgentRuntime(executable, cwd, activity, implement, completed, options = {}) {
  return (options.provider === 'claude' ? createClaudeRuntime : codexRuntime)(executable, cwd, activity, implement, completed, options);
}
