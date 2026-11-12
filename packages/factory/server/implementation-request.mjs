// Only explicit user skill invocations can request the host transition.
export function implementationRequest(thread) {
  if (thread.status?.type !== 'idle') return;
  const turn = thread.turns?.at(-1);
  if (turn?.status !== 'completed') return;
  const messages = turn.items.filter(item => item.type === 'userMessage');
  const invoked = messages.find(item => item.content?.some(part =>
    (part.type === 'skill' && part.name === 'implement') ||
    (part.type === 'text' && /^\s*\$implement(?:\s|$)/.test(part.text))));
  const last = turn.items.filter(item => item.type === 'agentMessage').at(-1);
  if (!invoked || last?.text.trim() !== 'Factory: start implementation.') return;
  const instructions = invoked.content.filter(part => part.type === 'text')
    .map(part => part.text.replace(/^\s*\$implement(?:\s+|$)/, '')).join('\n').trim();
  return {requestId: turn.id, instructions};
}
