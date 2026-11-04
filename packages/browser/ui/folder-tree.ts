import type {Folder, FolderTab} from './folder-model';
import type {SavedTab} from './model';

type TreeState = {tabs: SavedTab[]; folders: Folder[]; folderTabs: FolderTab[]};
export function folderTree(state: TreeState) {
  const all = [...state.tabs, ...state.folders];
  const byId = new Map(all.map(row => [row.id, row]));
  const parents = new Map(state.folderTabs.map(row => [row.id, row.folderId]));
  for (const tab of state.tabs) if (tab.parentTabId) parents.set(tab.id, tab.parentTabId);
  const parent = (id: string) => parents.get(id) ?? null;
  function ancestors(id: string): (string | null)[] {
    const result: (string | null)[] = [], seen = new Set<string>([id]);
    let current = parent(id);
    while (current && !seen.has(current)) {result.push(current); seen.add(current); current = parent(current);}
    result.push(null); return result;
  }
  const children = (workspaceId: string, parentId: string | null) => all
    .filter(row => row.workspaceId === workspaceId && parent(row.id) === parentId)
    .sort((a, b) => a.position.localeCompare(b.position));
  function subtree(id: string) {
    const result = new Set([id]);
    for (const current of result) for (const [id, parentId] of parents) if (parentId === current) result.add(id);
    return result;
  }
  const roots = (ids: string[]) => [...new Set(ids)].filter(id => !ancestors(id).some(ancestor => ancestor && ids.includes(ancestor)));
  const commonParent = (ids: string[]) => ids.length ? ancestors(ids[0]).find(parent => ids.every(id => ancestors(id).includes(parent))) ?? null : null;
  return {all, byId, parent, ancestors, children, subtree, roots, commonParent};
}
