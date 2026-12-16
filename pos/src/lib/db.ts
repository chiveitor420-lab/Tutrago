/**
 * Persistencia local en IndexedDB. Todo se guarda en el dispositivo de la caja:
 * si se corta Internet o se recarga el navegador no se pierde nada.
 */
export const DB_NAME = 'tutrago-pos';
const DB_VERSION = 1;
export const STORES = ['kv', 'users', 'products', 'shifts', 'sales', 'movements'] as const;
export type StoreName = (typeof STORES)[number];

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('users')) db.createObjectStore('users', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('products')) db.createObjectStore('products', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('shifts')) db.createObjectStore('shifts', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('sales')) {
        const s = db.createObjectStore('sales', { keyPath: 'id' });
        s.createIndex('shiftId', 'shiftId');
        s.createIndex('ticketNo', 'ticketNo', { unique: true });
      }
      if (!db.objectStoreNames.contains('movements')) {
        const m = db.createObjectStore('movements', { keyPath: 'id' });
        m.createIndex('shiftId', 'shiftId');
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

/** Sólo para tests. */
export function resetDbHandle() {
  dbPromise = null;
}

export function reqP<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Corre fn dentro de una transacción y resuelve cuando la transacción quedó escrita. */
export async function tx<T>(
  stores: StoreName[],
  mode: IDBTransactionMode,
  fn: (t: IDBTransaction) => Promise<T> | T
): Promise<T> {
  const db = await openDb();
  const t = db.transaction(stores, mode, { durability: 'strict' } as any);
  const done = new Promise<void>((resolve, reject) => {
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new Error('Transacción abortada'));
  });
  let result: T;
  try {
    result = await fn(t);
  } catch (e) {
    done.catch(() => {}); // el abort rechaza `done`; el error real es `e`
    try {
      t.abort();
    } catch {
      /* ya terminada */
    }
    throw e;
  }
  await done;
  return result;
}

export async function getAll<T>(store: StoreName): Promise<T[]> {
  return tx([store], 'readonly', (t) => reqP(t.objectStore(store).getAll() as IDBRequest<T[]>));
}

export async function getAllByIndex<T>(store: StoreName, index: string, key: IDBValidKey): Promise<T[]> {
  return tx([store], 'readonly', (t) => reqP(t.objectStore(store).index(index).getAll(key) as IDBRequest<T[]>));
}

export async function get<T>(store: StoreName, key: IDBValidKey): Promise<T | undefined> {
  return tx([store], 'readonly', (t) => reqP(t.objectStore(store).get(key) as IDBRequest<T | undefined>));
}

export async function put<T>(store: StoreName, value: T): Promise<void> {
  await tx([store], 'readwrite', (t) => reqP(t.objectStore(store).put(value)));
}

export async function kvGet<T>(key: string): Promise<T | undefined> {
  const row = await get<{ key: string; value: T }>('kv', key);
  return row?.value;
}

export async function kvSet<T>(key: string, value: T): Promise<void> {
  await put('kv', { key, value });
}

export function uid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2);
}
