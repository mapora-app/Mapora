/**
 * The real filesystem store.
 *
 * Every write is flushed with `fsync` on the file handle, and directory entries
 * are flushed separately - without that second step a file's CONTENTS can
 * survive a crash while its NAME does not, which is precisely the hybrid state
 * the commit protocol exists to prevent.
 */
import { constants } from 'node:fs';
import { mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { FileStore } from './store.ts';

/** Windows cannot fsync a directory handle; the call is skipped there. */
const DIRECTORY_SYNC_UNSUPPORTED = new Set(['EPERM', 'EISDIR', 'EACCES', 'ENOTSUP']);

function errnoOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

export class NodeFileStore implements FileStore {
  readonly #root: string;

  constructor(root: string) {
    this.#root = resolve(root);
  }

  get root(): string {
    return this.#root;
  }

  #absolute(path: string): string {
    return join(this.#root, ...path.split('/'));
  }

  async read(path: string): Promise<Uint8Array | undefined> {
    try {
      return new Uint8Array(await readFile(this.#absolute(path)));
    } catch (error) {
      if (errnoOf(error) === 'ENOENT') return undefined;
      throw error;
    }
  }

  async write(path: string, bytes: Uint8Array): Promise<void> {
    const absolute = this.#absolute(path);
    await mkdir(dirname(absolute), { recursive: true });
    const handle = await open(
      absolute,
      constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC,
    );
    try {
      await handle.write(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
  }

  async rename(from: string, to: string): Promise<void> {
    const target = this.#absolute(to);
    await mkdir(dirname(target), { recursive: true });
    await rename(this.#absolute(from), target);
  }

  async remove(path: string): Promise<void> {
    await rm(this.#absolute(path), { force: true, recursive: true });
  }

  async list(dir: string): Promise<readonly string[]> {
    try {
      return await readdir(dir === '' ? this.#root : this.#absolute(dir));
    } catch (error) {
      if (errnoOf(error) === 'ENOENT') return [];
      throw error;
    }
  }

  async syncDir(dir: string): Promise<void> {
    const absolute = dir === '' ? this.#root : this.#absolute(dir);
    await mkdir(absolute, { recursive: true });
    let handle;
    try {
      handle = await open(absolute, constants.O_RDONLY);
      await handle.sync();
    } catch (error) {
      const code = errnoOf(error);
      // On Windows this is expected and there is no equivalent call. Directory
      // durability is therefore weaker there; see docs/08-quality-gates.md.
      if (code !== undefined && DIRECTORY_SYNC_UNSUPPORTED.has(code)) return;
      throw error;
    } finally {
      await handle?.close();
    }
  }
}

/** A container path for a document file, in either container form. */
export function containerRoot(documentPath: string): string {
  return documentPath.endsWith(`.mapora${sep}`) || documentPath.endsWith('.mapora')
    ? documentPath
    : `${documentPath}.d`;
}
