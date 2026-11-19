import {api} from './client';

// Whiteboard web link previews from the agent worker (server/link-preview.mjs).
export type LinkPage = {url: string; title?: string; description?: string; text?: string; image?: {data: string; mimeType: string}};
async function job<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const {id} = await api<{id: string}>(path, body);
  const route = `/link-preview/${id}`;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const result = await api<{status: string; result?: T; message?: string}>(route);
      if (result.status === 'done') return result.result as T;
      if (result.status !== 'pending') throw new Error(result.message || 'Link preview unavailable');
      await new Promise<void>(resolve => setTimeout(resolve, 200));
    }
  } catch (error) {
    if (signal?.aborted) void api(route, {cancel: true}).catch(() => {});
    throw error;
  }
}
/** Page details; `tabId` reads a live browser card (with a screenshot fallback thumbnail). */
export const linkPage = (url: string, tabId?: string, {hidden = false, signal}: {hidden?: boolean; signal?: AbortSignal} = {}) =>
  job<LinkPage>('/link-preview', {url, ...tabId ? {tabId, hidden} : {}}, signal);
export const linkDescription = (page: LinkPage, signal?: AbortSignal) =>
  job<string>('/link-preview/describe', {url: page.url, title: page.title, description: page.description, text: page.text}, signal);
