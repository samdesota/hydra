import {nextPosition, type SavedTab} from './model';
import type {openRepository} from './repository';

export interface ExternalLink {id: string; url: string; remaining: number}

// Commit the workspace before native tab creation can notify any shell. Native
// uses this same UUID, so reconciliation never adopts it into another workspace.
export async function openExternalLink(
    repository: Awaited<ReturnType<typeof openRepository>>, request: ExternalLink,
    workspaceId: string, open: (id: string) => Promise<boolean>) {
  await repository.refresh();
  const row: SavedTab = {id: request.id, workspaceId, url: request.url,
    title: request.url, temporary: 1, position: nextPosition(repository.snapshot().tabs)};
  await repository.client.dispatch('putTabs', [row]);
  // An explicit rejection means no native tab exists. A transport failure is
  // ambiguous: retain the saved identity so a created tab cannot be misassigned.
  if (!await open(request.id)) {
    await repository.client.dispatch('removeTabs', [request.id]);
    throw new Error('The link could not be opened. Please try again.');
  }
}
