/**
 * `FileStore` on the browser's File System Access API, for the Edge build.
 *
 * The container is a folder the user picked; this store is rooted at its
 * handle and never reaches outside it - the browser enforces that, the same
 * rule the Tauri shell enforces in Rust.
 *
 * Written against the smallest structural slice of the API it uses rather
 * than the DOM's types, so `persist` stays environment-free and the store can
 * be crash-tested in Node against a fake (see `fake-fsa.ts`).
 *
 * # What it cannot promise
 *
 * The port asks `write` to FLUSH, and this store cannot: the API has no flush
 * for files a user picked (only the origin-private file system has one). A
 * write handed to the OS survives the browser or the app crashing, which the
 * commit protocol then recovers from exactly as on any store. It does not
 * survive the machine losing power before the OS writes it back. That is the
 * one guarantee the Edge build gives up against the Tauri store; see
 * docs/08-quality-gates.md, gate 5.
 *
 * `syncDir` is a no-op, which costs nothing on Windows: the Tauri store's is a
 * no-op there too, because Windows cannot flush a directory.
 *
 * # Rename without `move()`
 *
 * A rename is "write the target, then delete the source". The write is
 * atomic: the API stages it in a swap file and replaces the target whole on
 * `close()`, so a reader never sees half a file. A crash between the write
 * and the delete leaves both, and recovery - which classifies by content hash,
 * not by which step was reached - simply completes it again. `move()` exists
 * in Chromium but is not used: whether it may replace an existing file differs
 * between implementations, and the protocol renames onto existing files on
 * every save after the first.
 */
import type { FileStore } from './store.ts';

export interface FsWritable {
  /** `ArrayBuffer`-backed only: the browser refuses a SharedArrayBuffer view. */
  write(data: Uint8Array<ArrayBuffer>): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export interface FsFileHandle {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }>;
  createWritable(): Promise<FsWritable>;
}

export interface FsDirectoryHandle {
  readonly kind: 'directory';
  readonly name: string;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FsDirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FsFileHandle>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  keys(): AsyncIterable<string>;
}

/**
 * Chromium stages each write in `<name>.crswap` next to the file. A crash
 * mid-write can leave one behind; it is never part of a container, so it is
 * not listed.
 */
const SWAP_SUFFIX = '.crswap';

/** The API's "it is not there" errors - absent, or a file where a folder was expected. */
function isMissing(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;
  return name === 'NotFoundError' || name === 'TypeMismatchError';
}

/**
 * Container-relative, `/`-separated, and never climbing out: the same rule
 * the Rust store applies. The protocol only uses fixed names, so anything
 * else is a bug worth failing on.
 */
function segmentsOf(path: string): string[] {
  if (path === '') return [];
  const segments = path.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new Error(`refusing path ${JSON.stringify(path)}: not a plain relative path`);
    }
  }
  return segments;
}

export class BrowserFileStore implements FileStore {
  readonly #root: FsDirectoryHandle;

  constructor(root: FsDirectoryHandle) {
    this.#root = root;
  }

  get root(): FsDirectoryHandle {
    return this.#root;
  }

  /** The folder at `segments`, or undefined when it does not exist and `create` is false. */
  async #dir(
    segments: readonly string[],
    create: boolean,
  ): Promise<FsDirectoryHandle | undefined> {
    let dir = this.#root;
    for (const segment of segments) {
      try {
        dir = await dir.getDirectoryHandle(segment, { create });
      } catch (error) {
        if (!create && isMissing(error)) return undefined;
        throw error;
      }
    }
    return dir;
  }

  async read(path: string): Promise<Uint8Array | undefined> {
    const segments = segmentsOf(path);
    const name = segments.pop();
    if (name === undefined) return undefined;
    const dir = await this.#dir(segments, false);
    if (dir === undefined) return undefined;
    try {
      const file = await (await dir.getFileHandle(name)).getFile();
      return new Uint8Array(await file.arrayBuffer());
    } catch (error) {
      if (isMissing(error)) return undefined;
      throw error;
    }
  }

  async write(path: string, bytes: Uint8Array): Promise<void> {
    const segments = segmentsOf(path);
    const name = segments.pop();
    if (name === undefined) throw new Error('refusing to write the container root');
    const dir = (await this.#dir(segments, true))!;
    const writable = await (
      await dir.getFileHandle(name, { create: true })
    ).createWritable();
    try {
      // A copy: the type the browser accepts, and immune to the caller
      // changing `bytes` while the write is still in flight.
      await writable.write(new Uint8Array(bytes));
    } catch (error) {
      // Discard the swap file rather than leave it, and keep the target as it was.
      await writable.abort().catch(() => undefined);
      throw error;
    }
    await writable.close();
  }

  async rename(from: string, to: string): Promise<void> {
    const bytes = await this.read(from);
    if (bytes === undefined) throw new Error(`rename ${from} -> ${to}: no such file`);
    await this.write(to, bytes);
    await this.remove(from);
  }

  async remove(path: string): Promise<void> {
    const segments = segmentsOf(path);
    const name = segments.pop();
    if (name === undefined) throw new Error('refusing to remove the container root');
    const dir = await this.#dir(segments, false);
    if (dir === undefined) return;
    try {
      await dir.removeEntry(name, { recursive: true });
    } catch (error) {
      // The port's `remove` is "make sure this is gone", as on the other stores.
      if (!isMissing(error)) throw error;
    }
  }

  async list(dir: string): Promise<readonly string[]> {
    const handle = await this.#dir(segmentsOf(dir), false);
    if (handle === undefined) return [];
    const names: string[] = [];
    for await (const name of handle.keys()) {
      if (!name.endsWith(SWAP_SUFFIX)) names.push(name);
    }
    return names;
  }

  async syncDir(): Promise<void> {
    // Nothing to flush through this API - see the module comment.
  }
}
