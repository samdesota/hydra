import {codexExecutable} from './codex-executable.mjs';

export const providerName = provider => provider === 'claude' ? 'Claude' : 'Codex';
export const providerExecutable = provider => provider === 'claude' ? Promise.resolve(process.env.FACTORY_CLAUDE_BIN || 'claude') : codexExecutable();
// Planning exposes only read tools. In particular, plan mode alone is not a
// write boundary: Claude can otherwise ask to exit it or run shell commands.
export const claudeReadArgs = ['--tools', 'Read,Glob,Grep,WebFetch,WebSearch,Skill,AskUserQuestion', '--disallowedTools', 'mcp__*,ExitPlanMode,EnterPlanMode', '--strict-mcp-config'];
export function sessionArgs({provider = 'codex', runtimeArgs = [], cwd, kind = 'plan', threadId, sessionId, inbox, images = [], prompt}) {
  if (provider === 'claude') {
    const args = [...runtimeArgs, '--permission-mode', kind === 'plan' ? 'plan' : 'auto'];
    if (kind === 'plan') args.push(...claudeReadArgs);
    if (threadId) args.push('--resume', threadId); else args.push('--session-id', sessionId);
    if (inbox) args.push('--add-dir', inbox);
    if (images.length) prompt = `${prompt}\n\nInspect these attached screenshots using Read:\n${images.join('\n')}`;
    if (prompt) args.push('--', prompt);
    return args;
  }
  const args = [...(threadId ? ['resume'] : []), ...runtimeArgs, '--cd', cwd, '--sandbox', kind === 'plan' ? 'read-only' : 'workspace-write', '--ask-for-approval', kind === 'plan' ? 'never' : 'on-request'];
  // `--add-dir` is rejected with `--remote`; the app-server grants the run inbox instead.
  args.push('--no-alt-screen');
  for (const file of images) args.push('--image', file);
  if (threadId) args.push(threadId); else args.push('--');
  if (prompt) args.push(prompt);
  return args;
}
