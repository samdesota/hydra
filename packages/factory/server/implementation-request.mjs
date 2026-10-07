// Only an explicit native skill invocation can request the host transition.
// Check structured conversation items, never terminal output or tool output.
export function implementationRequest(thread) {
  if (thread.status?.type !== 'idle') return;
  const turn = thread.turns?.at(-1);
  if (turn?.status !== 'completed') return;
  const invoked = turn.items.some(item => item.type === 'userMessage' && item.content?.some(part =>
    (part.type === 'skill' && part.name === 'implement') ||
    (part.type === 'text' && /^\s*\$implement\s*$/.test(part.text))));
  const last = turn.items.filter(item => item.type === 'agentMessage').at(-1);
  if (invoked && last?.text.trim() === 'Factory: start implementation.') return turn.id;
}
