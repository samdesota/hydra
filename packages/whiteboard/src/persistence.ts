import {snapshotSchema, type Persistence} from './repository';
export async function openBrowserPersistence(): Promise<Persistence> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('hydra-whiteboards', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('state');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Close other Hydra windows to upgrade whiteboard storage'));
  });
  db.onversionchange = () => db.close();
  return {
    read: () => new Promise((resolve, reject) => {
      const request = db.transaction('state').objectStore('state').get('profile');
      request.onsuccess = () => { try { resolve(request.result === undefined ? undefined : snapshotSchema.parse(request.result)); } catch (error) { reject(error); } };
      request.onerror = () => reject(request.error);
    }),
    write: snapshot => new Promise((resolve, reject) => {
      const tx = db.transaction('state', 'readwrite', {durability: 'strict'});
      tx.objectStore('state').put(snapshot, 'profile');
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('Whiteboard save aborted'));
      tx.onerror = () => reject(tx.error);
    }),
    lock: operation => navigator.locks.request('hydra-whiteboard-writer', operation),
    close: () => db.close(),
  };
}
