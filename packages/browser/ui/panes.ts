import type {SavedTab} from './model';
import {positionAt} from './folder-model';

export const stackId = (tab: SavedTab) => tab.parentTabId || tab.id;
export const paneId = (tab: SavedTab) => tab.pane ?? 0;
export function stackPanes(tabs: SavedTab[], sourceId: string) {
  const source = tabs.find(tab => tab.id === sourceId);
  if (!source) return [];
  const members = tabs.filter(tab => stackId(tab) === stackId(source));
  // Empty panes disappear naturally; gaps in persisted IDs do not create blank columns.
  return [...new Set(members.map(paneId))].sort((a, b) => a - b).map(id => ({id,
    tabs: members.filter(tab => paneId(tab) === id).sort((a, b) =>
      (a.panePosition ?? (a.parentTabId ? a.position : '')).localeCompare(b.panePosition ?? (b.parentTabId ? b.position : ''))),
  }));
}
export function destinationPane(tabs: SavedTab[], sourceId: string) {
  const source = tabs.find(tab => tab.id === sourceId);
  const panes = stackPanes(tabs, sourceId), index = panes.findIndex(pane => pane.id === (source && paneId(source)));
  return panes[index + 1]?.id ?? panes[index]?.id ?? 0;
}
export function splitPane(tabs: SavedTab[], id: string, direction: 'left' | 'right' = 'left'): SavedTab[] {
  const source = tabs.find(tab => tab.id === id);
  if (!source) throw new Error('Tab no longer exists');
  const panes = stackPanes(tabs, id), pane = panes.find(pane => pane.id === paneId(source))!;
  if (pane.tabs.length < 2) throw new Error('A split needs at least two tabs');
  const positions = new Map(pane.tabs.filter(tab => tab.id !== id).map((tab, i) => [tab.id, positionAt(i)]));
  return tabs.map(tab => {
    if (stackId(tab) !== stackId(source)) return tab;
    if (tab.id === id) return {...tab, pane: pane.id + (direction === 'right' ? 1 : 0), panePosition: positionAt(0)};
    if (paneId(tab) === pane.id) return {...tab, pane: pane.id + (direction === 'left' ? 1 : 0), panePosition: positions.get(tab.id)!};
    return paneId(tab) > pane.id ? {...tab, pane: paneId(tab) + 1} : tab;
  });
}
