/**
 * The open map as a host sees it: which file it came from, where it saves,
 * and what to tell the user about it.
 *
 * Shared by the Tauri shell and the browser build. They differ only in how
 * the user picks a place to save and where the bytes land - a `FileStore` -
 * so that is all a host passes in. The rest, from rebuilding merge state to
 * telling the user an interrupted save was completed, is written once.
 *
 * # Saving, and autosaving
 *
 * Every save goes through one queue. A save reads the generation it follows
 * and writes the next, so two at once - an autosave meeting a Ctrl+S - would
 * both write the SAME generation, which the commit protocol cannot untangle.
 *
 * Autosave keeps an existing container up to date and nothing else: it never
 * creates one and never asks where. A map imported from .mmap waits for its
 * first Save; without that rule the shell would quietly create a folder beside
 * the .mmap, and the browser would open a folder picker in the middle of
 * typing.
 *
 * A save can finish after the user has moved on. It marks the map saved only
 * if the document is still the one it wrote - typing during a save leaves the
 * map dirty and the next autosave picks it up - and records the new generation
 * only if the same container is still open.
 *
 * # Other writers
 *
 * An agent, another window or the other machine may save this map too
 * (ADR-0021). Every save goes through a `SharedContainer`: it takes in what
 * the others saved first, and writes its merge state under a name of its
 * own, so no save replaces another's. `checkForChanges` takes theirs in
 * between saves - the host calls it every few seconds - and the map on
 * screen updates without counting as an edit of this session's.
 *
 * # Pictures and attachments
 *
 * Their bytes are files in the container's `assets/`, beside the document
 * (ADR-0020). A file goes in when it is added, if the map has a folder, and
 * before the topic that refers to it changes. A map without one yet - new, or
 * imported - keeps its files here, and every save first makes sure the folder
 * holds every file the document refers to, taking them from here or from the
 * folder the map was in before Save as. So a saved topic never points at
 * nothing, whichever way it got there.
 *
 * AGPL-3.0-only, like the rest of `ui`.
 */
import { describeFidelity, importMmap } from '@mapora/convert';
import { filesOf, type MaporaDocument, type Instant } from '@mapora/core';
import { joinStates, loroFactory, type CrdtDocument } from '@mapora/crdt';
import {
  SharedContainer,
  ensureFiles,
  getFile,
  openContainer,
  putFile,
  sha256Hex,
  type OpenResult,
  type SharedWriter,
  type ContainerMeta,
  type FileStore,
} from '@mapora/persist';
import { Autosaver, type Clock } from './autosave.ts';
import type { MapView } from './map-view.ts';

/** Somewhere to save: the store the bytes go to, and the name to show. */
export interface SaveTarget {
  readonly store: FileStore;
  readonly name: string;
}

/** Ask the user where to save; `null` when they cancel. */
export type PickSaveTarget = (suggested: string) => Promise<SaveTarget | null>;

export type NoticeKind = 'info' | 'warn';

/** The part of a MapView a session uses - narrow, so a session tests without a canvas. */
export type SessionView = Pick<
  MapView,
  'document' | 'dirty' | 'crdtSnapshot' | 'markSaved' | 'open' | 'absorb'
>;

export interface MapSessionOptions {
  readonly view: SessionView;
  /** This replica's CRDT peer id. */
  readonly peer: string;
  readonly now: () => Instant;
  /** One line for the user: a fidelity report, a recovery, a failure. '' clears it. */
  readonly notice: (text: string, kind: NoticeKind) => void;
  /** The name changed, or a save cleared the dirty mark. */
  readonly onTitle: () => void;
  /** Pause after the last change before an autosave. Default 1.5 s; 0 turns it off. */
  readonly autosaveMs?: number;
  /** For tests: whose timers the autosave uses. */
  readonly clock?: Clock;
  /**
   * Commit an edit a control is still holding - the note being typed, which
   * reaches the document on a pause or on leaving the box. Called before
   * anything here reads or replaces the view's document, so Ctrl+S in the
   * middle of a sentence saves the sentence.
   */
  readonly commitPending?: () => void;
}

export class MapSession {
  readonly #view: SessionView;
  readonly #peer: string;
  readonly #now: () => Instant;
  readonly #notice: (text: string, kind: NoticeKind) => void;
  readonly #onTitle: () => void;
  readonly #autosaver: Autosaver | undefined;
  readonly #commitPending: () => void;

  #store: FileStore | undefined = undefined;
  #meta: ContainerMeta | undefined = undefined;
  /** The map's folder, shared with whatever else saves it. Set with `#store`. */
  #shared: SharedContainer | undefined = undefined;
  #name = 'New map';
  /** What the last import carried across and what it could not - see `importReport`. */
  #importReport: string | undefined = undefined;
  /** The tail of the save queue. Every save waits for the one before. */
  #queue: Promise<unknown> = Promise.resolve();
  /** Said once per failing streak, not after every keystroke. */
  #autosaveWarned = false;
  /** Files added while the map had no folder to put them in, kept until a save does. */
  readonly #pendingFiles = new Map<string, Uint8Array>();
  /** The folder the map was in before Save as, for the files the new one does not hold yet. */
  #previousStore: FileStore | undefined = undefined;

  constructor(options: MapSessionOptions) {
    this.#view = options.view;
    this.#peer = options.peer;
    this.#now = options.now;
    this.#notice = options.notice;
    this.#onTitle = options.onTitle;
    this.#commitPending = options.commitPending ?? (() => undefined);
    const delay = options.autosaveMs ?? 1500;
    this.#autosaver =
      delay > 0 ? new Autosaver(() => this.#autosave(), delay, options.clock) : undefined;
  }

  get name(): string {
    return this.#name;
  }

  /**
   * The open map's import report - the fidelity table and every warning - or
   * `undefined` for a map that was not imported. Kept for whoever wants it
   * (the shells put it in the title's tooltip) rather than announced: a
   * table of counts across the top of every map opened was noise.
   */
  get importReport(): string | undefined {
    return this.#importReport;
  }

  /** The store saves go to, once there is one. */
  get store(): FileStore | undefined {
    return this.#store;
  }

  /** Whether changes save themselves: only once the map has a container. */
  get autosaving(): boolean {
    return this.#autosaver !== undefined && this.#meta !== undefined;
  }

  /** The map changed. Hosts call this from MapView's \`onChange\`. */
  changed(): void {
    if (this.autosaving) this.#autosaver!.changed();
  }

  /** Resolves once no save is writing. Starts nothing; the pause timer keeps running. */
  async settled(): Promise<void> {
    await this.#queue;
  }

  /** Save now anything an autosave is waiting to save - the window is closing. */
  async flush(): Promise<void> {
    this.#commitPending();
    await this.#autosaver?.flush();
    await this.#queue;
  }

  /**
   * Keep `bytes` with this map, and return the name a topic refers to them
   * by. Into its folder now when it has one - so call this BEFORE changing
   * the topic - and otherwise at its first save.
   */
  async addFile(bytes: Uint8Array): Promise<string> {
    const store = this.#store;
    if (store !== undefined) return putFile(store, bytes);
    const name = await sha256Hex(bytes);
    this.#pendingFiles.set(name, bytes);
    return name;
  }

  /** The bytes of one of this map's files, checked against their name - or `undefined` when they are not anywhere. */
  async readFile(name: string): Promise<Uint8Array | undefined> {
    const pending = this.#pendingFiles.get(name);
    if (pending !== undefined) return pending;
    for (const store of [this.#store, this.#previousStore]) {
      if (store === undefined) continue;
      const bytes = await getFile(store, name);
      if (bytes !== undefined) return bytes;
    }
    return undefined;
  }

  /** This session as one of the map's writers. */
  #writer(): SharedWriter {
    return {
      name: this.#peer,
      current: () => ({
        document: this.#view.document,
        crdtState: this.#view.crdtSnapshot(),
      }),
      absorb: (state) => {
        this.#view.absorb(state);
      },
    };
  }

  /** Where the map saves now - or nowhere - and what of its merge state is already in hand. */
  #share(store: FileStore | undefined, opened?: OpenResult): void {
    this.#store = store;
    this.#shared =
      store === undefined
        ? undefined
        : new SharedContainer(
            store,
            this.#writer(),
            opened === undefined
              ? undefined
              : { meta: opened.meta, crdtStates: opened.crdtStates.map((s) => s.name) },
          );
  }

  /**
   * Take in what another writer - an agent, another window - saved to this
   * map since it was last looked at. Cheap when nothing was: one listing.
   * Queued behind any save, so the two never interleave. True if anything
   * came in.
   */
  checkForChanges(): Promise<boolean> {
    const shared = this.#shared;
    if (shared === undefined) return Promise.resolve(false);
    const run = this.#queue.then(() =>
      this.#shared === shared ? shared.refresh() : false,
    );
    this.#queue = run.catch(() => undefined);
    return run.catch((error: unknown) => {
      this.#notice(
        `Changes saved elsewhere could not be taken in: ${error instanceof Error ? error.message : String(error)}`,
        'warn',
      );
      return false;
    });
  }

  /** A different map: the files kept for the one before are not this one's. */
  #forgetFiles(): void {
    this.#pendingFiles.clear();
    this.#previousStore = undefined;
  }

  /**
   * Start a new map - `document`, from the host's `blankMap` or its example -
   * called `name`, with nowhere to save yet: its first save asks where, and
   * until then nothing autosaves.
   * Asking whether to discard unsaved changes is the host's, before this.
   */
  newMap(document: MaporaDocument, name = 'New map'): void {
    this.#commitPending(); // into the map being left
    this.#autosaver?.cancel();
    this.#share(undefined);
    this.#forgetFiles();
    this.#meta = undefined;
    this.#name = name;
    this.#importReport = undefined;
    this.#view.open(document, loroFactory.fromDocument(this.#peer, document));
    this.#notice('', 'info');
    this.#onTitle();
  }

  /**
   * Import a MindManager map. \`saveTo\` is where it saves - the shell puts a
   * container beside the \`.mmap\`; the browser cannot write beside a file it
   * was only shown, so there the first save asks.
   */
  importMmap(bytes: Uint8Array, name: string, saveTo?: FileStore): void {
    this.#commitPending(); // into the map being left, not the one arriving
    const imported = importMmap(bytes, { now: this.#now() });
    this.#autosaver?.cancel();
    this.#share(saveTo);
    this.#forgetFiles();
    this.#meta = undefined;
    this.#name = name;
    this.#view.open(
      imported.document,
      loroFactory.fromDocument(this.#peer, imported.document),
    );

    this.#importReport = [describeFidelity(imported.fidelity), ...imported.warnings].join(
      '\n',
    );
    // Said only when something the file had is not in the map. The rest -
    // counts, rules imported inert - is in the report, one hover away.
    this.#notice(
      imported.skipped === 0
        ? ''
        : `${imported.skipped} topic${imported.skipped === 1 ? '' : 's'} or link${imported.skipped === 1 ? '' : 's'} in "${name}" could not be imported. Hover the map's name for the report.`,
      'warn',
    );
    this.#onTitle();
  }

  /** Open a saved container, finishing or undoing an interrupted save first. */
  async openContainer(target: SaveTarget): Promise<void> {
    // A save still writing could be writing THIS container; let it finish
    // before recovery reads a half-written one and "repairs" it.
    this.#commitPending();
    this.#autosaver?.cancel();
    await this.#queue;
    const result = await openContainer(target.store);
    this.#importReport = undefined;
    this.#share(target.store, result);
    this.#forgetFiles();
    this.#meta = result.meta;
    this.#name = target.name;
    const crdt = this.#crdtFor(result.document, result.crdtStates);
    // The merge of every writer's state is the map. document.json is one
    // writer's save, and may be behind another's - unless a person edited
    // it, when it is the newer of the two.
    this.#view.open(
      result.externallyEdited || crdt.rebuilt ? result.document : crdt.replica.project(),
      crdt.replica,
    );

    const notes: string[] = [];
    if (result.recovery !== 'none') {
      notes.push(
        result.recovery === 'rolled-forward'
          ? 'An interrupted save was completed when this opened.'
          : 'An interrupted save was rolled back when this opened.',
      );
    }
    if (result.externallyEdited) {
      notes.push(
        'document.json does not match meta.json: this map was edited outside Mapora. That is allowed - the difference will be replayed as an edit.',
      );
    }
    this.#notice(notes.join('  ·  '), notes.length > 0 ? 'warn' : 'info');
    this.#onTitle();
  }

  /** Save where it saves now, or ask where if it has nowhere yet. */
  async save(pick: PickSaveTarget): Promise<boolean> {
    this.#commitPending();
    if (this.#store === undefined) return this.saveAs(pick);
    this.#autosaver?.cancel(); // this save covers whatever it was waiting for
    return this.#enqueue(false);
  }

  async saveAs(pick: PickSaveTarget): Promise<boolean> {
    this.#commitPending();
    const suggested = this.#name.replace(/\.(mmap|mapora)$/i, '');
    const target = await pick(suggested);
    if (target === null) return false;
    this.#autosaver?.cancel();
    await this.#queue;
    // Its files are copied across by the save, from the folder it was in.
    if (this.#store !== undefined) this.#previousStore = this.#store;
    this.#share(target.store);
    this.#meta = undefined;
    this.#name = target.name;
    return this.#enqueue(false);
  }

  #autosave(): Promise<boolean> {
    this.#commitPending();
    if (!this.autosaving || !this.#view.dirty) return Promise.resolve(true);
    return this.#enqueue(true);
  }

  /** Append a save to the queue, so it runs only after every earlier one. */
  #enqueue(quiet: boolean): Promise<boolean> {
    const run = this.#queue.then(() => this.#write(quiet));
    this.#queue = run.catch(() => undefined);
    return run;
  }

  async #write(quiet: boolean): Promise<boolean> {
    const shared = this.#shared;
    if (shared === undefined) return false;
    const store = shared.store;
    // Snapshot what is being saved: the user may keep typing while it writes.
    const document = this.#view.document;
    try {
      // The files first: a topic saved before its picture would point at
      // nothing after a crash between the two. One the map refers to and no
      // folder holds - pasted from another map - stays missing; it is not a
      // reason to refuse the save.
      const wanted = filesOf(document);
      const missing = await ensureFiles(store, wanted, (name) => this.#fileFor(name));
      if (this.#store === store) {
        for (const name of wanted)
          if (!missing.includes(name)) this.#pendingFiles.delete(name);
      }
      // With the merge state, unlike the CLI: that is what makes a saved
      // container mergeable rather than merely readable - and what another
      // writer's save takes in rather than overwrites.
      const { meta, document: saved } = await shared.save();
      // Only if the same container is still open: another may have been opened
      // while this was writing, and its generation is not this one.
      if (this.#shared === shared) this.#meta = meta;
      // Only if nothing changed meanwhile: otherwise those changes are unsaved.
      if (this.#shared === shared && this.#view.document === saved)
        this.#view.markSaved();
      if (!quiet) this.#notice(`Saved — generation ${meta.generation}.`, 'info');
      else if (this.#autosaveWarned) this.#notice('', 'info');
      this.#autosaveWarned = false;
      this.#onTitle();
      return true;
    } catch (error) {
      if (!quiet || !this.#autosaveWarned) {
        this.#notice(`${quiet ? 'Autosave' : 'Save'} failed: ${String(error)}`, 'warn');
      }
      if (quiet) this.#autosaveWarned = true;
      return false;
    }
  }

  /** A file for a save to copy in: one kept here, or one in the folder before Save as. */
  #fileFor(name: string): Promise<Uint8Array | undefined> {
    const pending = this.#pendingFiles.get(name);
    if (pending !== undefined) return Promise.resolve(pending);
    if (this.#previousStore === undefined) return Promise.resolve(undefined);
    return getFile(this.#previousStore, name);
  }

  /** Seed or rejoin the CRDT for a document just loaded. */
  #crdtFor(
    document: MaporaDocument,
    states: OpenResult['crdtStates'],
  ): { replica: CrdtDocument; rebuilt: boolean } {
    if (states.length === 0) {
      return { replica: loroFactory.fromDocument(this.#peer, document), rebuilt: true };
    }
    // Every writer's state, merged - if they are one map's history.
    const replica = joinStates(
      this.#peer,
      states.map((s) => s.bytes),
    );
    if (replica !== undefined) return { replica, rebuilt: false };
    // Merge state we cannot read - or copies started separately, which merged
    // would double every topic - is not a reason to refuse the document: the
    // document IS the source of truth per ADR-0003, and merge state can be
    // rebuilt from it. Say so rather than failing the open.
    this.#notice(
      'The saved merge state could not be read, or came from copies of this map started separately, so it was rebuilt from the document.',
      'warn',
    );
    return { replica: loroFactory.fromDocument(this.#peer, document), rebuilt: true };
  }
}
