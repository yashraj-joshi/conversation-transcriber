// Transcripts, lists and playback positions saved on this device (spec 005 FR-019, FR-021, FR-023).
// Deliberately a separate database from store.js: signing out clears all of this one and can never touch
// recordings that haven't uploaded yet. Every failure is treated as "not saved", never as an error.

const DB_NAME = 'ct-library';
const STORES = ['transcripts', 'lists', 'positions'];
let dbPromise = null;
let epoch = 0; // raised by clear(), so a request that started before sign-out can't save its result afterwards

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, 1);
      r.onupgradeneeded = () => STORES.forEach((s) => r.result.createObjectStore(s));
      r.onsuccess = () => {
        r.result.onversionchange = () => { r.result.close(); dbPromise = null; };
        r.result.onclose = () => { dbPromise = null; }; // the browser removed the data
        resolve(r.result);
      };
      r.onerror = () => reject(r.error);
    });
    dbPromise.catch(() => { dbPromise = null; });
  }
  return dbPromise;
}

async function run(stores, mode, fn) {
  const tx = (await open()).transaction(stores, mode);
  return new Promise((resolve, reject) => {
    let result;
    const r = fn(tx);
    if (r) r.onsuccess = () => { result = r.result; };
    tx.oncomplete = () => resolve(result);
    tx.onabort = tx.onerror = () => reject(tx.error);
  });
}

async function get(store, key) {
  try {
    return (await run([store], 'readonly', (tx) => tx.objectStore(store).get(key))) || null;
  } catch (err) {
    console.warn('[library]', err);
    return null;
  }
}

async function put(store, key, value, session) {
  try {
    await open();
    if (session !== epoch) return; // signed out meanwhile
    await run([store], 'readwrite', (tx) => { tx.objectStore(store).put(value, key); });
  } catch (err) {
    console.warn('[library]', err);
  }
}

/** Take this before a request and pass it to the save functions. */
export const session = () => epoch;

export const getTranscript = (key) => get('transcripts', key);
export const putTranscript = (key, value, s) => put('transcripts', key, { ...value, savedAt: Date.now() }, s);
export const getList = (name) => get('lists', name).then((v) => v && v.items);
export const putList = (name, items, s) => put('lists', name, { items, savedAt: Date.now() }, s);
export const getPosition = (key) => get('positions', key);
export const putPosition = (key, value) => put('positions', key, { ...value, updatedAt: Date.now() }, epoch);

/** Forget one transcript on this device (it was deleted, here or elsewhere). */
export async function forget(key) {
  try {
    await run(['transcripts', 'positions'], 'readwrite', (tx) => {
      tx.objectStore('transcripts').delete(key);
      tx.objectStore('positions').delete(key);
    });
  } catch (err) {
    console.warn('[library]', err);
  }
}

/** Forget every saved transcript whose key matches. */
export async function prune(matches) {
  try {
    const keys = await run(['transcripts'], 'readonly', (tx) => tx.objectStore('transcripts').getAllKeys());
    for (const key of keys.filter(matches)) await forget(key);
  } catch (err) {
    console.warn('[library]', err);
  }
}

/** Remove everything. Rejects if the browser refuses, so that the caller can say so. */
export async function clear() {
  epoch++;
  await run(STORES, 'readwrite', (tx) => STORES.forEach((s) => tx.objectStore(s).clear()));
}
