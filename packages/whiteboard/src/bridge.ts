// Native messages are limited to 512 KiB. Chunks stay below that even when JSON
// escapes every character. Both migration and normal image edits use this path.
export const CHUNK_SIZE = 48_000;
export interface BoardTransport {request<T>(path: string, body?: unknown): Promise<T>}
export function boardRpc(transport: BoardTransport, prefix = '/whiteboards') {
  return async <T>(value: unknown): Promise<T> => {
    const id = crypto.randomUUID(), json = JSON.stringify(value);
    try {
      for (let offset = 0; offset < json.length; offset += CHUNK_SIZE)
        await transport.request(`${prefix}/upload`, {id, offset, data: json.slice(offset, offset + CHUNK_SIZE)});
      let page = await transport.request<{data: string; next: number; done: boolean}>(`${prefix}/call`, {id});
      const chunks = [page.data];
      while (!page.done) {
        page = await transport.request(`${prefix}/download`, {id, offset: page.next});
        chunks.push(page.data);
      }
      return JSON.parse(chunks.join(''));
    } finally {await transport.request(`${prefix}/release`, {id}).catch(() => {});}
  };
}
