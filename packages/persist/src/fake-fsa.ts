/**
 * A fake of the File System Access API's handles, for crash-testing
 * `BrowserFileStore` in Node. Test support; not exported from the package.
 *
 * It copies the behaviour the store relies on, as Chromium shows it:
 *
 * - a write is staged in `<name>.crswap`, visible beside the file, and
 *   replaces the file whole on `close()` - never part-way;
 * - `getFileHandle(name, { create: true })` creates an EMPTY file at once, so
 *   a crash just after it leaves an empty file behind;
 * - "not there" is a `NotFoundError`, and a file where a folder is expected
 *   (or the reverse) is a `TypeMismatchError`.
 *
 * And it can crash. Every mutating call ticks a shared counter, and the Nth
 * throws `SimulatedCrash` with everything done so far left exactly as it is -
 * a swap file not yet swapped, an empty file just created - which is what a
 * power cut does to the browser's own steps.
 */
import type { FsDirectoryHandle, FsFileHandle, FsWritable } from './browser-store.ts';
import { SimulatedCrash } from './store.ts';

class Faults {
  calls = 0;
  failAt = Number.POSITIVE_INFINITY;

  tick(operation: string): void {
    this.calls += 1;
    if (this.calls === this.failAt) throw new SimulatedCrash(operation);
  }
}

const notFound = (name: string): DOMException =>
  new DOMException(`${name} was not found`, 'NotFoundError');
const mismatch = (name: string): DOMException =>
  new DOMException(`${name} is not the kind of entry asked for`, 'TypeMismatchError');

function concat(chunks: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

export class FakeFile implements FsFileHandle {
  readonly kind = 'file' as const;
  readonly name: string;
  bytes = new Uint8Array(0);
  readonly #parent: FakeDirectory;
  readonly #faults: Faults;

  constructor(name: string, parent: FakeDirectory, faults: Faults) {
    this.name = name;
    this.#parent = parent;
    this.#faults = faults;
  }

  async getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer> }> {
    const copy = this.bytes.slice();
    return { arrayBuffer: async () => copy.buffer };
  }

  async createWritable(): Promise<FsWritable> {
    this.#faults.tick(`open ${this.name} for writing`);
    const swapName = `${this.name}.crswap`;
    const swap = new FakeFile(swapName, this.#parent, this.#faults);
    this.#parent.entries.set(swapName, swap);
    const chunks: Uint8Array[] = [];
    return {
      write: async (data) => {
        this.#faults.tick(`write ${this.name}`);
        chunks.push(data.slice());
        swap.bytes = concat(chunks);
      },
      close: async () => {
        this.#faults.tick(`close ${this.name}`);
        this.bytes = concat(chunks);
        this.#parent.entries.delete(swapName);
      },
      abort: async () => {
        this.#parent.entries.delete(swapName);
      },
    };
  }
}

export class FakeDirectory implements FsDirectoryHandle {
  readonly kind = 'directory' as const;
  readonly name: string;
  readonly entries = new Map<string, FakeDirectory | FakeFile>();
  readonly #faults: Faults;

  constructor(name = 'map.mapora', faults: Faults = new Faults()) {
    this.name = name;
    this.#faults = faults;
  }

  /** Crash at the Nth mutating call from now: 1 is the very next one. */
  crashAfter(n: number): void {
    this.#faults.failAt = this.#faults.calls + n;
  }

  disarm(): void {
    this.#faults.failAt = Number.POSITIVE_INFINITY;
  }

  /** Mutating calls made so far, across the whole tree. */
  get calls(): number {
    return this.#faults.calls;
  }

  async getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FsDirectoryHandle> {
    const entry = this.entries.get(name);
    if (entry !== undefined) {
      if (entry.kind !== 'directory') throw mismatch(name);
      return entry;
    }
    if (options?.create !== true) throw notFound(name);
    this.#faults.tick(`create folder ${name}`);
    const created = new FakeDirectory(name, this.#faults);
    this.entries.set(name, created);
    return created;
  }

  async getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FsFileHandle> {
    const entry = this.entries.get(name);
    if (entry !== undefined) {
      if (entry.kind !== 'file') throw mismatch(name);
      return entry;
    }
    if (options?.create !== true) throw notFound(name);
    this.#faults.tick(`create file ${name}`);
    const created = new FakeFile(name, this, this.#faults);
    this.entries.set(name, created);
    return created;
  }

  async removeEntry(name: string, options?: { recursive?: boolean }): Promise<void> {
    const entry = this.entries.get(name);
    if (entry === undefined) throw notFound(name);
    if (
      entry.kind === 'directory' &&
      entry.entries.size > 0 &&
      options?.recursive !== true
    ) {
      throw new DOMException(`${name} is not empty`, 'InvalidModificationError');
    }
    this.#faults.tick(`remove ${name}`);
    this.entries.delete(name);
  }

  async *keys(): AsyncIterable<string> {
    yield* [...this.entries.keys()];
  }
}
