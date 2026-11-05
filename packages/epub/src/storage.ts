import {locationSchema, type Book, type Location} from './model.ts';
let database: Promise<IDBDatabase> | undefined;
function open() {
  return database ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('hydra-books', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('books', {keyPath: 'id'});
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
