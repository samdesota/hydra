// Drafts belong to a conversation, including when its view is unmounted.
const key = (sessionId: string) => `hydra.agents.draft.${sessionId}`;
export function readDraft(sessionId: string): string {
  try {return localStorage.getItem(key(sessionId)) || '';} catch {return '';}
}
export function writeDraft(sessionId: string, value: string): void {
  // Storage availability must never prevent typing or sending.
  try {
    if (value) localStorage.setItem(key(sessionId), value);
    else localStorage.removeItem(key(sessionId));
  } catch {}
}
