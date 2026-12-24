/**
 * A map more than one writer saves - an agent working on it while it is open,
 * a second window, the other machine through a synced folder. ADR-0021.
 *
 * Before this, a save wrote "the generation after the one I last saw", and a
 * second writer's save in between was simply replaced: its changes were in the
 * files overwritten and nowhere in what overwrote them. Checking first and
 * reading back after cannot close that - a folder has no compare-and-swap - so
 * the merge state is never overwritten at all:
 *
 * - Every save writes its writer's whole merge state to a NEW file in `crdt/`,
 *   named for the writer, its save count and the document saved with it.
 * - The map is all those files merged; merging is commutative and idempotent,
 *   so it does not matter who saved first or how often each was taken in.
 * - A writer removes only files it has already taken in, and only after its
 *   own new file - which holds everything they held - is committed. Files are
 *   never rewritten, so a file it read cannot have changed under it.
 *
 * `document.json` is still written by every save, so it can be one writer's
 * behind the merged state; readers rebuild the document from the merge state.
 * Environment-free, and free of the CRDT package: the writer is a port.
 */
import { serialiseDocument, type MaporaDocument } from '@mapora/core';
import {
  CONTAINER,
  crdtStateName,
  crdtStateNames,
  readMeta,
  saveContainer,
  type ContainerMeta,
} from './container.ts';
import { sha256Hex } from './files.ts';
import type { FileStore } from './store.ts';

/** What a shared container needs of the writer saving it - in practice, a CRDT replica. */
export interface SharedWriter {
  /** This writer's name among the map's writers: unique to it, the same for all its saves. */
  readonly name: string;
  /** The document to save, and the merge state it is the projection of - as of now. */
  current(): { readonly document: MaporaDocument; readonly crdtState: Uint8Array };
  /** Take in merge state another writer saved. Commutative and idempotent. */
  absorb(crdtState: Uint8Array): void;
}

export class SharedContainer {
  readonly store: FileStore;
  readonly #writer: SharedWriter;
  /** Merge-state files already taken in - which this writer's next save holds, and may remove. */
  readonly #absorbed = new Set<string>();
  #seq = 0;
  #meta: ContainerMeta | undefined;

  /**
   * `opened`: the names of the merge-state files the writer was built from,
   * when it was built from this container - see `OpenResult.crdtStates`.
   */
  constructor(
    store: FileStore,
    writer: SharedWriter,
    opened?: { readonly meta: ContainerMeta; readonly crdtStates: readonly string[] },
  ) {
    this.store = store;
    this.#writer = writer;
    this.#meta = opened?.meta;
    for (const name of opened?.crdtStates ?? []) this.#absorbed.add(name);
  }

  /** The meta.json of this writer's last save, or of the container as opened. */
  get meta(): ContainerMeta | undefined {
    return this.#meta;
  }

  /**
   * Take in whatever other writers have saved since this one last looked.
   * True if anything new came in. Cheap when nothing did: one listing.
   */
  async refresh(): Promise<boolean> {
    let took = false;
    for (const name of await crdtStateNames(this.store)) {
      if (this.#absorbed.has(name)) continue;
      const bytes = await this.store.read(`${CONTAINER.crdtDir}/${name}`);
      // Gone already: whoever removed it had taken it in, and saved a file that holds it.
      if (bytes === undefined) continue;
      this.#writer.absorb(bytes);
      this.#absorbed.add(name);
      took = true;
    }
    return took;
  }

  /**
   * Save the writer's map: first take in what others saved, then write it all
   * - the document, and the merge state under a new name - and remove the
   * files it now holds. Returns what was saved.
   *
   * Refuses, rather than overwrites, a newer save that left no merge state -
   * the CLI keeps none - since nothing could be merged with it.
   */
  async save(): Promise<{ meta: ContainerMeta; document: MaporaDocument }> {
    const onDisk = await readMeta(this.store);
    await this.refresh();
    // A newer save than this writer has seen, that says it kept no merge
    // state: the CLI's. Its changes are in document.json alone.
    if (
      onDisk !== undefined &&
      this.#meta !== undefined &&
      onDisk.documentSha256 !== this.#meta.documentSha256 &&
      onDisk.crdtState === undefined
    ) {
      throw new Error(
        'this map was saved meanwhile by something that keeps no merge state, so saving here would lose its changes - reopen it',
      );
    }

    const { document, crdtState } = this.#writer.current();
    const sha = await sha256Hex(new TextEncoder().encode(serialiseDocument(document)));
    this.#seq += 1;
    const name = crdtStateName(this.#writer.name, this.#seq, sha);
    const replaces = [...this.#absorbed];
    const meta = await saveContainer(this.store, document, {
      crdtState,
      crdtFile: name,
      crdtReplaces: replaces,
      writer: `${this.#writer.name}-${this.#seq}`,
      ...(onDisk !== undefined ? { previous: onDisk } : {}),
    });
    this.#absorbed.clear();
    this.#absorbed.add(name);
    this.#meta = meta;
    return { meta, document };
  }
}
