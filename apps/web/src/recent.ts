/**
 * Recently opened maps, remembered across launches.
 *
 * A page never sees a file's path, but it may keep the file's HANDLE in
 * IndexedDB and use it again after asking permission. That is what makes a
 * recent list possible in a browser at all.
 *
 * A convenience, so it fails quietly: no IndexedDB (a private window, cleared
 * site data) means an empty list, never a broken app.
 */

export type RecentKind = 'container' | 'mmap';

export interface RecentEntry {
  readonly key: string;
  readonly name: string;
  readonly kind: RecentKind;
  readonly handle: FileSystemDirectoryHandle | FileSystemFileHandle;
  readonly openedAt: number;
}

const DATABASE = 'mapora';
const STORE = 'recent';
/** Since version 2: one-off things to remember, such as the maps folder. */
const SETTINGS = 'settings';
const LIMIT = 10;

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function database(): Promise<IDBDatabase> {
  const opening = indexedDB.open(DATABASE, 2);
  opening.onupgradeneeded = () => {
    // From nothing, or from version 1, which had only the recent list.
    const db = opening.result;
    if (!db.objectStoreNames.contains(STORE))
      db.createObjectStore(STORE, { keyPath: 'key' });
    if (!db.objectStoreNames.contains(SETTINGS)) db.createObjectStore(SETTINGS);
  };
  return request(opening);
}

async function withStore<T>(
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore) => Promise<T>,
  name: string = STORE,
): Promise<T> {
  const db = await database();
  try {
    return await use(db.transaction(name, mode).objectStore(name));
  } finally {
    db.close();
  }
}

/**
 * The folder the user keeps their maps in - remembered, so links between
 * maps can be followed after a restart without choosing it again. A page can
 * reach only folders it was given; this is the one links are followed in.
 */
export async function storedMapsFolder(): Promise<FileSystemDirectoryHandle | undefined> {
  try {
    return await withStore(
      'readonly',
      (store) =>
        request(
          store.get('mapsFolder') as IDBRequest<FileSystemDirectoryHandle | undefined>,
        ),
      SETTINGS,
    );
  } catch (error) {
    console.warn('the maps folder is unavailable:', error);
    return undefined;
  }
}

export async function rememberMapsFolder(
  handle: FileSystemDirectoryHandle,
): Promise<void> {
  try {
    await withStore(
      'readwrite',
      (store) => request(store.put(handle, 'mapsFolder')),
      SETTINGS,
    );
  } catch (error) {
    console.warn('could not remember the maps folder:', error);
  }
}

async function all(): Promise<RecentEntry[]> {
  return withStore('readonly', (store) =>
    request(store.getAll() as IDBRequest<RecentEntry[]>),
  );
}

export async function listRecent(): Promise<RecentEntry[]> {
  try {
    return (await all()).sort((a, b) => b.openedAt - a.openedAt);
  } catch (error) {
    console.warn('recent maps unavailable:', error);
    return [];
  }
}

/** Put `handle` at the top of the list, replacing any older entry for the same file. */
export async function remember(
  kind: RecentKind,
  handle: FileSystemDirectoryHandle | FileSystemFileHandle,
): Promise<void> {
  try {
    const existing = await all();
    const stale: string[] = [];
    for (const entry of existing) {
      // The same file or folder, however it was reached.
      if (entry.kind === kind && (await entry.handle.isSameEntry(handle)))
        stale.push(entry.key);
    }
    const keep = existing
      .filter((entry) => !stale.includes(entry.key))
      .sort((a, b) => b.openedAt - a.openedAt)
      .slice(0, LIMIT - 1);
    const evicted = existing.filter(
      (entry) => !stale.includes(entry.key) && !keep.includes(entry),
    );
    const entry: RecentEntry = {
      key: `${kind}:${crypto.randomUUID()}`,
      name: handle.name,
      kind,
      handle,
      openedAt: Date.now(),
    };
    await withStore('readwrite', async (store) => {
      for (const key of [...stale, ...evicted.map((e) => e.key)])
        await request(store.delete(key));
      await request(store.put(entry));
    });
  } catch (error) {
    console.warn('could not remember a recent map:', error);
  }
}

export async function forget(key: string): Promise<void> {
  try {
    await withStore('readwrite', (store) => request(store.delete(key)));
  } catch (error) {
    console.warn('could not forget a recent map:', error);
  }
}
