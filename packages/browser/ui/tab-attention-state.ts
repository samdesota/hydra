export type ReadTurns = Record<string, Record<string, number>>;
export type AttentionTab = {id: string; sessions: string[]};

/** Each tab remembers which completed turns have been viewed there. */
export function updateReadTurns(previous: ReadTurns, tabs: AttentionTab[], completed: Record<string, number>, selected: string): ReadTurns {
  const next: ReadTurns = {};
  for (const tab of tabs) {
    const before = previous[tab.id];
    next[tab.id] = {};
    for (const id of tab.sessions) {
      // Existing history is read when a tab/session is first encountered.
      next[tab.id][id] = tab.id === selected || before?.[id] === undefined ? completed[id] || 0 : before[id];
    }
  }
  return next;
}

export function hasUnreadTurn(read: ReadTurns, tab: AttentionTab, completed: Record<string, number>) {
  return tab.sessions.some(id => read[tab.id]?.[id] !== undefined && (completed[id] || 0) > read[tab.id][id]);
}
