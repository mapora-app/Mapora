/**
 * The storage port, plus the two stores the tests need.
 *
 * Why a port at all: gate 5 requires crashing the save at every single write,
 * rename and directory sync, and asserting the container still opens. Killing a
 * real process at every syscall is impractical to do exhaustively, so the fault
 * is injected at THIS boundary instead.
 *
 * What that buys and what it does not, stated plainly: it exhaustively tests
 * OUR commit protocol, which is where the bugs we can actually fix live. It does
 * NOT test the operating system's durability guarantees - write reordering, or
 * an `fsync` that lies. Those need a real kill-and-reboot harness, which is a
 * separate and much slower thing. See docs/08-quality-gates.md.
 */

/** All paths are relative to the container root, with `/` separators. */
export interface FileStore {
  read(path: string): Promise<Uint8Array | undefined>;
  /** Write and flush the file itself. Must create parent directories. */
  write(path: string, bytes: Uint8Array): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  /** Names directly under `dir`, files and directories, unsorted. */
  list(dir: string): Promise<readonly string[]>;
  /**
   * Flush the directory entry itself, so a rename or create is durable.
   * Without this, a file's contents can survive a crash while its NAME does not.
   */
  syncDir(dir: string): Promise<void>;
}

export class SimulatedCrash extends Error {
  readonly operation: string;

  constructor(operation: string) {
    super(`simulated crash during ${operation}`);
    this.name = 'SimulatedCrash';
    this.operation = operation;
  }
}

function parentOf(path: string): string {
  const cut = path.lastIndexOf('/');
  return cut <= 0 ? '' : path.slice(0, cut);
}

/** In-memory store, for the exhaustive crash sweep. */
export class MemoryStore implements FileStore {
  readonly #files = new Map<string, Uint8Array>();

  constructor(from?: MemoryStore) {
    if (from !== undefined) {
      for (const [path, bytes] of from.#files) this.#files.set(path, bytes.slice());
    }
  }

  snapshot(): MemoryStore {
    return new MemoryStore(this);
  }

  paths(): readonly string[] {
    return [...this.#files.keys()].sort();
  }

  read(path: string): Promise<Uint8Array | undefined> {
    const found = this.#files.get(path);
    return Promise.resolve(found === undefined ? undefined : found.slice());
  }

  write(path: string, bytes: Uint8Array): Promise<void> {
    this.#files.set(path, bytes.slice());
    return Promise.resolve();
  }

  rename(from: string, to: string): Promise<void> {
    const bytes = this.#files.get(from);
    if (bytes === undefined) return Promise.reject(new Error(`rename: missing ${from}`));
    this.#files.set(to, bytes);
    this.#files.delete(from);
    return Promise.resolve();
  }

  remove(path: string): Promise<void> {
    this.#files.delete(path);
    return Promise.resolve();
  }

  list(dir: string): Promise<readonly string[]> {
    const prefix = dir === '' ? '' : `${dir}/`;
    const names = new Set<string>();
    for (const path of this.#files.keys()) {
      if (!path.startsWith(prefix)) continue;
      const rest = path.slice(prefix.length);
      if (rest === '') continue;
      const cut = rest.indexOf('/');
      names.add(cut < 0 ? rest : rest.slice(0, cut));
    }
    return Promise.resolve([...names]);
  }

  syncDir(_dir: string): Promise<void> {
    return Promise.resolve();
  }
}

/**
 * Wraps a store and throws on the Nth mutating operation.
 *
 * Reads are not counted: a crash during a read loses nothing, and counting them
 * would make the injection points depend on how often the code happens to read.
 */
export class FaultStore implements FileStore {
  #operations = 0;
  readonly #inner: FileStore;
  readonly #failAt: number;

  constructor(inner: FileStore, failAt: number) {
    this.#inner = inner;
    this.#failAt = failAt;
  }

  /** How many mutating operations ran. Used to size the exhaustive sweep. */
  get operations(): number {
    return this.#operations;
  }

  #tick(operation: string): void {
    this.#operations++;
    if (this.#operations === this.#failAt) throw new SimulatedCrash(operation);
  }

  read(path: string): Promise<Uint8Array | undefined> {
    return this.#inner.read(path);
  }

  async write(path: string, bytes: Uint8Array): Promise<void> {
    this.#tick(`write ${path}`);
    await this.#inner.write(path, bytes);
  }

  async rename(from: string, to: string): Promise<void> {
    this.#tick(`rename ${from} -> ${to}`);
    await this.#inner.rename(from, to);
  }

  async remove(path: string): Promise<void> {
    this.#tick(`remove ${path}`);
    await this.#inner.remove(path);
  }

  list(dir: string): Promise<readonly string[]> {
    return this.#inner.list(dir);
  }

  async syncDir(dir: string): Promise<void> {
    this.#tick(`syncDir ${dir}`);
    await this.#inner.syncDir(dir);
  }
}

/**
 * A fault store that crashes PART WAY THROUGH a write, leaving a truncated
 * file. This is the torn-write case: the bytes are there but incomplete, and a
 * naive roll-forward would install them.
 */
export class TornWriteStore implements FileStore {
  #writes = 0;
  readonly #inner: FileStore;
  readonly #tearAtWrite: number;
  readonly #keepFraction: number;

  constructor(inner: FileStore, tearAtWrite: number, keepFraction = 0.5) {
    this.#inner = inner;
    this.#tearAtWrite = tearAtWrite;
    this.#keepFraction = keepFraction;
  }

  read(path: string): Promise<Uint8Array | undefined> {
    return this.#inner.read(path);
  }

  async write(path: string, bytes: Uint8Array): Promise<void> {
    this.#writes++;
    if (this.#writes === this.#tearAtWrite) {
      const keep = Math.max(0, Math.floor(bytes.length * this.#keepFraction));
      await this.#inner.write(path, bytes.slice(0, keep));
      throw new SimulatedCrash(`torn write ${path} (${keep}/${bytes.length} bytes)`);
    }
    await this.#inner.write(path, bytes);
  }

  rename(from: string, to: string): Promise<void> {
    return this.#inner.rename(from, to);
  }
  remove(path: string): Promise<void> {
    return this.#inner.remove(path);
  }
  list(dir: string): Promise<readonly string[]> {
    return this.#inner.list(dir);
  }
  syncDir(dir: string): Promise<void> {
    return this.#inner.syncDir(dir);
  }
}

export { parentOf };
