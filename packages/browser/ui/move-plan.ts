import {folderTree} from './folder-tree';
import {positionAt, type Folder, type FolderTab} from './folder-model';
import type {SavedTab, Workspace} from './model';

export type MoveState = {tabs: SavedTab[]; folders: Folder[]; folderTabs: FolderTab[]; workspaces: Workspace[]};
export type MoveIntent =
  | {kind: 'move'; ids: string[]; workspaceId: string; containerId: string | null; beforeId: string | null}
  | {kind: 'promote'; id: string; parentId: string};

// The preview and the server run exactly the same planner. No DOM or persistence
// is involved here; an invalid destination cannot produce a partial move.
export function planMove(state: MoveState, intent: MoveIntent): MoveState {
  const next = {workspaces: state.workspaces, tabs: state.tabs.map(row => ({...row})), folders: state.folders.map(row => ({...row})), folderTabs: state.folderTabs.map(row => ({...row}))};
  const tree = folderTree(state);
  const tab = (id: string) => next.tabs.find(row => row.id === id)!;
  const membership = (id: string, folderId: string | null) => {
    next.folderTabs = next.folderTabs.filter(row => row.id !== id);
    if (folderId) next.folderTabs.push({id, folderId});
  };
  if (intent.kind === 'promote') {
    const parent = tab(intent.parentId), promoted = tab(intent.id);
    if (!parent || parent.parentTabId || !promoted || promoted.parentTabId !== parent.id || promoted.workspaceId !== parent.workspaceId) throw new Error('Parent relationship changed; try the drop again');
    const children = tree.children(parent.workspaceId, parent.id);
    const remaining = [parent, ...children.filter(row => row.id !== promoted.id).map(row => tab(row.id))];
    promoted.parentTabId = null; promoted.position = parent.position;
    const folderId = tree.parent(parent.id); membership(parent.id, null); membership(promoted.id, folderId);
    remaining.forEach((row,index) => {row.parentTabId = promoted.id; row.position = children[index].position;});
    return next;
  }
  if (!state.workspaces.some(row => row.id === intent.workspaceId)) throw new Error('Workspace no longer exists');
  if (!intent.ids.length || intent.ids.some(id => !tree.byId.has(id))) throw new Error('Dragged item no longer exists');
  const roots = tree.roots(intent.ids);
  const container = intent.containerId ? tree.byId.get(intent.containerId) : null;
  if (intent.containerId && (!container || container.workspaceId !== intent.workspaceId)) throw new Error('Destination no longer exists in this workspace');
  const parent = container && next.tabs.find(row => row.id === container.id);
  if (parent?.parentTabId) throw new Error('Choose a top-level parent tab');
  if (intent.containerId && roots.some(id => tree.subtree(id).has(intent.containerId!))) throw new Error('An item cannot be nested inside itself or its descendants');
  if (parent && roots.some(id => state.folders.some(row => row.id === id))) throw new Error('Folders cannot be placed inside a tab group');
  const moving = parent ? roots.flatMap(id => [id, ...tree.children(tree.byId.get(id)!.workspaceId,id).map(row => row.id)]) : roots;
  const siblings = tree.children(intent.workspaceId,intent.containerId).filter(row => !moving.includes(row.id));
  if (intent.beforeId && moving.includes(intent.beforeId)) return state;
  const index = intent.beforeId === null ? siblings.length : siblings.findIndex(row => row.id === intent.beforeId);
  if (index < 0) throw new Error('Destination no longer exists');
  siblings.splice(index,0,...moving.map(id => tree.byId.get(id)!));
  for (const id of roots) {
    for (const child of tree.subtree(id)) {
      const row = tab(child) || next.folders.find(row => row.id === child)!;
      row.workspaceId = intent.workspaceId;
    }
  }
  for (const id of moving) {
    const row = tab(id);
    if (row) row.parentTabId = parent?.id || null;
    membership(id, parent ? null : intent.containerId);
  }
  siblings.forEach((row,index) => {(tab(row.id) || next.folders.find(folder => folder.id === row.id)!).position = positionAt(index);});
  return next;
}

export function moveDescription(state: MoveState, intent: MoveIntent): string {
  if (intent.kind === 'promote') return 'Make parent';
  const name = (id: string) => state.folders.find(row => row.id === id)?.name || state.tabs.find(row => row.id === id)?.title || 'Untitled tab';
  const container = intent.containerId ? name(intent.containerId) : state.workspaces.find(row => row.id === intent.workspaceId)?.name || 'workspace';
  return `${intent.beforeId ? `Before ${name(intent.beforeId)}` : 'At the end'} in ${container}`;
}
