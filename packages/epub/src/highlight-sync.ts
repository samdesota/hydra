import {chapterLabel} from './model';
import {listBooks, listHighlights, onHighlightsChanged} from './storage';

type AgentRequest = <T>(path: string, body?: unknown) => Promise<T>;
// The agent worker cannot read the profile's IndexedDB, so the browser mirrors a
// read-only copy of every highlight through its private agent pipe. Each
// request line is bounded, so large libraries are sent in replace+append chunks.
const CHUNK_BYTES = 200_000;
let request: AgentRequest | undefined, running = false, dirty = false;
let timer: ReturnType<typeof setTimeout> | undefined;
export function configureHighlightSync(value: AgentRequest) {
  if (request) return;
  request = value;
  onHighlightsChanged(schedule); schedule();
}
function schedule() {clearTimeout(timer); timer = setTimeout(() => void run(), 300);}
async function run() {
  if (!request) return;
  if (running) {dirty = true; return;}
  running = true;
  try {
    const [books, highlights] = await Promise.all([listBooks(), listHighlights()]);
    const metadata = new Map(books.map(book => [book.id, book.metadata]));
    const chunks: object[][] = [[]];
    let size = 0;
    for (const highlight of highlights) {
      const book = metadata.get(highlight.bookId);
      const record = {id: highlight.id, bookId: highlight.bookId, book: book?.title || 'Unknown book', author: book?.author || '',
        chapter: chapterLabel(book, highlight.href), text: highlight.text, note: highlight.note, color: highlight.color, created: highlight.created, updated: highlight.updated};
      const bytes = JSON.stringify(record).length;
      if (chunks.at(-1)!.length && size + bytes > CHUNK_BYTES) {chunks.push([]); size = 0;}
      chunks.at(-1)!.push(record); size += bytes;
    }
    for (const [index, chunk] of chunks.entries()) await request('/epubs/highlights', {replace: index === 0, highlights: chunk});
  } catch (cause) {
    // Older native builds do not have this route; highlights remain local.
    if (!/Unknown|Invalid EPUB|does not support agent sessions/.test(String(cause))) console.warn('Highlights could not be shared with agents:', cause);
  } finally {
    running = false;
    if (dirty) {dirty = false; schedule();}
  }
}
