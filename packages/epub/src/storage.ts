import {highlightSchema, locationSchema, type Book, type Highlight, type Location} from './model.ts';
let database: Promise<IDBDatabase> | undefined;
function open() {
  return database ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('hydra-books', 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', {keyPath: 'id'});
      if (!db.objectStoreNames.contains('highlights')) db.createObjectStore('highlights', {keyPath: 'id'}).createIndex('bookId', 'bookId');
    };
    request.onsuccess = () => {request.result.onversionchange = () => {request.result.close(); database = undefined;}; resolve(request.result);};
    request.onerror = () => {database = undefined; reject(request.error);};
    request.onblocked = () => reject(new Error('Close other Hydra windows to update the library.'));
  });
}
export async function listBooks(): Promise<Book[]> {
  const db = await open();
  return new Promise((resolve, reject) => {const request = db.transaction('books').objectStore('books').getAll(); request.onsuccess = () => resolve(request.result.sort((a: Book, b: Book) => b.added - a.added)); request.onerror = () => reject(request.error);});
}
export async function getBook(id: string): Promise<Book> {
  const db = await open();
  return new Promise((resolve, reject) => {const request = db.transaction('books').objectStore('books').get(id); request.onsuccess = () => request.result ? resolve(request.result) : reject(new Error('Book unavailable. Import the original EPUB into this profile’s library.')); request.onerror = () => reject(request.error);});
}
async function update(id: string, change: (old?: Book) => Book) {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('books', 'readwrite', {durability: 'strict'}), store = tx.objectStore('books');
    const request = store.get(id);
    request.onsuccess = () => {try {store.put(change(request.result));} catch (error) {tx.abort(); reject(error);}};
    tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error || new Error('Book could not be saved.'));
  });
}
export const saveBook = (book: Book) => update(book.id, old => old || book);
export const saveProgress = (id: string, progress: Location) => update(id, old => {
  if (!old) throw new Error('Book unavailable.'); return {...old, progress: locationSchema.parse(progress)};
});

const listeners = new Set<() => void>();
/** Notifies open views (and the agent mirror) after any highlight is written. */
export function onHighlightsChanged(listener: () => void) {listeners.add(listener); return () => void listeners.delete(listener);}
export async function listHighlights(bookId?: string): Promise<Highlight[]> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const store = db.transaction('highlights').objectStore('highlights');
    const request = bookId ? store.index('bookId').getAll(bookId) : store.getAll();
    request.onsuccess = () => resolve((request.result as Highlight[]).sort((a, b) => a.created - b.created)); request.onerror = () => reject(request.error);
  });
}
export async function getHighlight(id: string): Promise<Highlight | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const request = db.transaction('highlights').objectStore('highlights').get(id);
    request.onsuccess = () => resolve(request.result as Highlight | undefined); request.onerror = () => reject(request.error);
  });
}
async function writeHighlight(change: (store: IDBObjectStore) => void) {
  const db = await open();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('highlights', 'readwrite', {durability: 'strict'});
    try {change(tx.objectStore('highlights'));} catch (error) {tx.abort(); reject(error); return;}
    tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error || new Error('Highlight could not be saved.'));
  });
  for (const listener of listeners) listener();
}
export const saveHighlight = (highlight: Highlight) => writeHighlight(store => store.put(highlightSchema.parse(highlight)));
export const deleteHighlight = (id: string) => writeHighlight(store => store.delete(id));
