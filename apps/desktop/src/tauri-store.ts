/**
 * `FileStore`, backed by the shell's Rust commands.
 *
 * The port exists precisely so this is possible: `persist` holds the commit
 * protocol and knows nothing about where the bytes land, so the same staged
 * write, journal and rename that gate 5 crash-tests in memory runs unchanged
 * against a real disk here. `NodeFileStore` is the other implementation, and
 * the CLI and the app therefore write byte-identical containers.
 *
 * Paths are container-relative with `/` separators, exactly as the port says.
 * The Rust side refuses anything else, and refuses a root the user has not
 * chosen through a dialog - see src-tauri/src/store.rs.
 */
import { invoke } from '@tauri-apps/api/core';
import type { FileStore } from '@mapora/persist';

/**
 * Bytes cross the IPC boundary as a JSON array of numbers, which costs roughly
 * four bytes of transport per byte of document. That is fine at the sizes M1
 * deals with - the author's own map is 56 topics - and the fix, if a profile
 * ever asks for one, is a raw IPC body rather than a change to this interface.
 */
function toBytes(value: number[] | null): Uint8Array | undefined {
  return value === null ? undefined : Uint8Array.from(value);
}

export class TauriFileStore implements FileStore {
  readonly #root: string;

  constructor(root: string) {
    this.#root = root;
  }

  get root(): string {
    return this.#root;
  }

  async read(path: string): Promise<Uint8Array | undefined> {
    return toBytes(
      await invoke<number[] | null>('store_read', { root: this.#root, path }),
    );
  }

  async write(path: string, bytes: Uint8Array): Promise<void> {
    await invoke('store_write', {
      root: this.#root,
      path,
      bytes: Array.from(bytes),
    });
  }

  async rename(from: string, to: string): Promise<void> {
    await invoke('store_rename', { root: this.#root, from, to });
  }

  async remove(path: string): Promise<void> {
    await invoke('store_remove', { root: this.#root, path });
  }

  async list(dir: string): Promise<readonly string[]> {
    return await invoke<string[]>('store_list', { root: this.#root, dir });
  }

  async syncDir(dir: string): Promise<void> {
    await invoke('store_sync_dir', { root: this.#root, dir });
  }
}

/** What the shell opened for us. Mirrors `Opened` in src-tauri/src/store.rs. */
export interface Opened {
  readonly path: string;
  readonly kind: 'mmap' | 'container';
  readonly bytes: number[] | null;
}

export const shell = {
  startupFile: (): Promise<Opened | null> => invoke<Opened | null>('startup_file'),
  pickMap: (): Promise<Opened | null> => invoke<Opened | null>('pick_map'),
  pickContainer: (): Promise<Opened | null> => invoke<Opened | null>('pick_container'),
  pickSaveTarget: (suggested: string): Promise<string | null> =>
    invoke<string | null>('pick_save_target', { suggested }),
  containerFor: (path: string): Promise<string> =>
    invoke<string>('container_for', { path }),
  /** A map to link to: its path only - nothing is opened or granted. */
  pickLinkTarget: (folder: boolean): Promise<string | null> =>
    invoke<string | null>('pick_link_target', { folder }),
  /** Open where a link in the map at `from` leads; refused unless it is a map. */
  followLink: (from: string, href: string): Promise<Opened> =>
    invoke<Opened>('follow_link', { from, href }),
  /** Open again a map this session opened before - for Back. */
  reopenMap: (path: string): Promise<Opened> => invoke<Opened>('reopen_map', { path }),
  /** Whether agents may change the map in `root` directly - the person's own list (ADR-0033). */
  agentsDirect: (root: string): Promise<DirectStatus> =>
    invoke<DirectStatus>('agents_direct', { root }),
  /** Allow it, once the person says so in a dialog of Windows' own. */
  agentsAllowDirect: (root: string): Promise<DirectStatus> =>
    invoke<DirectStatus>('agents_allow_direct', { root }),
  /** Agents may only suggest changes to it. */
  agentsSuggestOnly: (root: string): Promise<DirectStatus> =>
    invoke<DirectStatus>('agents_suggest_only', { root }),
};

/** Mirrors `DirectStatus` in src-tauri/src/agents.rs. */
export interface DirectStatus {
  readonly allowed: boolean;
  readonly since: string | null;
  readonly problem: string | null;
}
