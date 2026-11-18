const identity = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
// Conversations are native pages served by their own WebUI host (browser
// overlay hydra/agent_page.cc), separate from the shell's renderer, so each tab,
// floating window and whiteboard card keeps its document and scroll position.
export const AGENT_PAGE_ORIGIN = 'chrome://hydra-agent';
// A page's title until its session has one; the shell does not copy it onto cards.
export const AGENT_PAGE_TITLE = 'Agent session';
// Saved by earlier builds, which drew conversations inside the shell.
const legacy = new RegExp(`^hydra-agent://(${identity})$`);
const page = new RegExp(`^chrome://hydra-agent/(${identity})(?:\\?([^#]*))?$`);
export type AgentPageContext = {boardId: string; cardId: string};
export function agentTabUrl(id: string, whiteboard?: AgentPageContext) {
  const base = `${AGENT_PAGE_ORIGIN}/${id}`;
  return whiteboard ? `${base}?${new URLSearchParams({board: whiteboard.boardId, card: whiteboard.cardId})}` : base;
}
export function agentIdFromUrl(url: string): string | undefined {
  return page.exec(url)?.[1] || legacy.exec(url)?.[1];
}
/** The address earlier builds saved, rewritten for the native agent page. */
export function migrateAgentUrl(url: string) {
  const id = legacy.exec(url)?.[1];
  return id ? agentTabUrl(id) : undefined;
}
/**
 * A conversation's real title from its page, or undefined while the page shows
 * a placeholder: its default, or the address Chromium uses before it loads.
 */
export function agentPageTitle(title: string, url: string) {
  const id = agentIdFromUrl(url);
  const value = title.trim();
  if (!value || value === AGENT_PAGE_TITLE || (id && value.includes(id)) || value.startsWith(AGENT_PAGE_ORIGIN)) return undefined;
  return value;
}
/** The session and whiteboard card an agent page shows. */
export function parseAgentPageUrl(url: string): {id: string; whiteboard?: AgentPageContext} | undefined {
  const match = page.exec(url);
  if (!match) return undefined;
  const query = new URLSearchParams(match[2] || ''), boardId = query.get('board'), cardId = query.get('card');
  return {id: match[1], ...(boardId && cardId ? {whiteboard: {boardId, cardId}} : {})};
}
