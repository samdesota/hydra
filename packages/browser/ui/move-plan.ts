import {folderTree} from './folder-tree';
import {positionAt, type Folder, type FolderTab} from './folder-model';
import {extensionFavoriteId, type Favorite} from './favorite-model';
import type {SavedTab, Workspace} from './model';

export type MoveState = {tabs: SavedTab[]; folders: Folder[]; folderTabs: FolderTab[]; workspaces: Workspace[]; favorites?: Favorite[]};
export type MoveIntent =
  // `temporary` picks the sidebar section for root-level drops; omitted, tabs keep theirs.
  | {kind: 'move'; ids: string[]; workspaceId: string; containerId: string | null; beforeId: string | null; temporary?: boolean}
  | {kind: 'promote'; id: string; parentId: string}
  // Favorites are ordered within a workspace; `beforeId` names another favorite there.
  // An extension `id` is either its Chromium id (from the menu) or its favorite row id.
  | {kind: 'favorite'; id: string; workspaceId: string; extension?: boolean; beforeId: string | null}
  | {kind: 'unfavorite'; id: string};

// The preview and the server run exactly the same planner. No DOM or persistence
// is involved here; an invalid destination cannot produce a partial move.
export function planMove(state: MoveState, intent: MoveIntent): MoveState {
  const next = {workspaces: state.workspaces, tabs: state.tabs.map(row => ({...row})), folders: state.folders.map(row => ({...row})), folderTabs: state.folderTabs.map(row => ({...row})), favorites: (state.favorites ?? []).map(row => ({...row}))};
  const tree = folderTree(state);
  const tab = (id: string) => next.tabs.find(row => row.id === id)!;
  const membership = (id: string, folderId: string | null) => {
    next.folderTabs = next.folderTabs.filter(row => row.id !== id);
    if (folderId) next.folderTabs.push({id, folderId});
  };
  if (intent.kind === 'favorite') {
    const workspaceId = intent.workspaceId;
    if (!state.workspaces.some(row => row.id === workspaceId)) throw new Error('Workspace no longer exists');
    const id = intent.extension && !intent.id.includes('/') ? extensionFavoriteId(workspaceId, intent.id) : intent.id;
    if (intent.beforeId === id) return state;
    if (intent.extension && !id.startsWith(workspaceId + '/')) throw new Error('Favorites stay in their workspace');
    if (!intent.extension) {
      if (state.folders.some(row => row.id === id)) throw new Error('Folders cannot be favorites');
      const row = tab(id);
      if (!row) throw new Error('Dragged item no longer exists');
      if (state.tabs.some(child => child.parentTabId === id)) throw new Error('Tabs with subtabs cannot be favorites');
      // A favorite leaves the workspace tree; if it returns, it lands with kept tabs.
      row.parentTabId = null; row.temporary = 0; row.workspaceId = workspaceId; membership(id, null);
    }
    const others = next.favorites.filter(row => row.workspaceId === workspaceId && row.id !== id).sort((a, b) => a.position.localeCompare(b.position));
    const index = intent.beforeId === null ? others.length : others.findIndex(row => row.id === intent.beforeId);
    if (index < 0) throw new Error('Destination no longer exists');
    others.splice(index, 0, {id, workspaceId, kind: intent.extension ? 'extension' : 'tab', position: ''});
    next.favorites = [...next.favorites.filter(row => row.workspaceId !== workspaceId && row.id !== id), ...others.map((row, i) => ({...row, position: positionAt(i)}))];
    return next;
  }
  if (intent.kind === 'unfavorite') {
    if (!next.favorites.some(row => row.id === intent.id)) throw new Error('Favorite no longer exists');
    next.favorites = next.favorites.filter(row => row.id !== intent.id);
    return next;
  }
  if (intent.kind === 'promote') {
    const parent = tab(intent.parentId), promoted = tab(intent.id);
    if (!parent || parent.parentTabId || !promoted || promoted.parentTabId !== parent.id || promoted.workspaceId !== parent.workspaceId) throw new Error('Parent relationship changed; try the drop again');
    const children = tree.children(parent.workspaceId, parent.id);
    const remaining = [parent, ...children.filter(row => row.id !== promoted.id).map(row => tab(row.id))];
    promoted.parentTabId = null; promoted.position = parent.position; promoted.temporary = parent.temporary ?? null;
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
  if (!intent.containerId && intent.temporary && roots.some(id => state.folders.some(row => row.id === id))) throw new Error('Folders stay in the permanent section');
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
    if (row) {
      row.parentTabId = parent?.id || null;
      // Folder contents are permanent; subtabs share their parent's section.
      if (parent) row.temporary = parent.temporary ?? null;
      else if (intent.containerId) row.temporary = 0;
      else if (intent.temporary !== undefined) row.temporary = intent.temporary ? 1 : 0;
    }
    membership(id, parent ? null : intent.containerId);
  }
  for (const row of next.tabs) if (row.parentTabId && moving.includes(row.parentTabId)) row.temporary = tab(row.parentTabId).temporary ?? null;
  siblings.forEach((row,index) => {(tab(row.id) || next.folders.find(folder => folder.id === row.id)!).position = positionAt(index);});
  // Moving a favorite back into the sidebar tree removes it from favorites.
  next.favorites = next.favorites.filter(row => !moving.includes(row.id));
  return next;
}

export function moveDescription(state: MoveState, intent: MoveIntent): string {
  if (intent.kind === 'promote') return 'Make parent';
  if (intent.kind === 'favorite') return intent.beforeId ? 'Add to favorites, before another favorite' : 'Add to favorites';
  if (intent.kind === 'unfavorite') return 'Remove from favorites';
  const name = (id: string) => state.folders.find(row => row.id === id)?.name || state.tabs.find(row => row.id === id)?.title || 'Untitled tab';
  const section = intent.temporary === undefined || intent.containerId ? '' : intent.temporary ? ' temporary tabs' : ' permanent tabs';
  const container = intent.containerId ? name(intent.containerId) : `${state.workspaces.find(row => row.id === intent.workspaceId)?.name || 'workspace'}${section}`;
  return `${intent.beforeId ? `Before ${name(intent.beforeId)}` : 'At the end'} in ${container}`;
}
