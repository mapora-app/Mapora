/**
 * One writer's copy of a map whose folder others save too - the open app, an
 * agent, a sync (ADR-0021): opened from every writer's merge state, brought
 * up to date with what others saved since, and saved under a merge state of
 * its own, never over anyone else's.
 *
 * The agent's workspace writes through one; so does `mapora sync`.
 */
import { diffToEffects, type MaporaDocument } from '@mapora/core';
import { joinStates, loroFactory, randomPeer, type CrdtDocument } from '@mapora/crdt';
import { SharedContainer, openContainer, type FileStore } from '@mapora/persist';

export class SharedMap {
  readonly #replica: CrdtDocument;
  #document: MaporaDocument;
  #shared!: SharedContainer;

  private constructor(replica: CrdtDocument) {
    this.#replica = replica;
    this.#document = replica.project();
  }

  /** Open the map in `store`. The store is the only map it can reach. */
  static async open(store: FileStore): Promise<SharedMap> {
    const opened = await openContainer(store);
    const peer = randomPeer();
    // Every writer's state, merged - or, when there is none, or they are not
    // one map's history, a new one from the document, the last complete save.
    const joined = joinStates(
      peer,
      opened.crdtStates.map((s) => s.bytes),
    );
    const replica: CrdtDocument =
      joined ?? loroFactory.fromDocument(peer, opened.document);
    // A person's edit to document.json is newer than any merge state: replayed in.
    if (joined !== undefined && opened.externallyEdited) {
      replica.applyEffects(diffToEffects(replica.project(), opened.document));
    }
    const map = new SharedMap(replica);
    map.#shared = new SharedContainer(
      store,
      {
        name: replica.peer,
        current: () => ({ document: map.#document, crdtState: replica.exportSnapshot() }),
        absorb: (state) => {
          if (!replica.sharesHistoryWith(state)) {
            throw new Error(
              'another copy of this map was started separately, so the two cannot be merged - reopen the map in Mapora and start this again',
            );
          }
          replica.importBytes(state);
          map.#document = replica.project();
        },
      },
      { meta: opened.meta, crdtStates: opened.crdtStates.map((s) => s.name) },
    );
    return map;
  }

  get document(): MaporaDocument {
    return this.#document;
  }

  /** The map's revision now, as the CRDT's version vector in text. */
  get rev(): string {
    return this.#replica.revision();
  }

  /** Take in what anyone else saved since the last look. */
  async refresh(): Promise<void> {
    await this.#shared.refresh();
  }

  /** The map as it was at `rev`, or `undefined` for a rev this map cannot go back to. */
  projectAt(rev: string): MaporaDocument | undefined {
    return this.#replica.projectAt(rev);
  }

  /** `next` into the merge state, and saved at once under this writer's own file. */
  async commit(next: MaporaDocument): Promise<void> {
    this.#replica.applyEffects(diffToEffects(this.#document, next));
    this.#document = next;
    await this.#shared.save();
  }
}
