/**
 * The `.mapora` container: open, save, and recover.
 *
 * Only the DIRECTORY form (`map.mapora/`) is implemented. The format specifies
 * a zip form too, which needs a dependency and is purely additive, so it waits.
 * That resolves open question Q2.
 *
 * The problem this module exists to solve: a container is several files, and no
 * filesystem can rename several files atomically. A crash part way through a
 * save must leave either the OLD document or the NEW one - never a mixture of
 * both, where `meta.json` describes a `document.json` that was never written.
 *
 * The protocol, with one commit point:
 *
 *   1. write every new file to `<name>.tmp-<gen>` and flush it
 *   2. write `journal/commit-<gen>.json`, listing each staged file and its hash
 *      <-- COMMIT POINT. Before here, roll back. After here, roll forward.
 *   3. rename each staged file onto its target
 *   4. delete the journal record
 *
 * A crash before step 2 leaves staged files nobody references: discard them,
 * and the previous version is untouched. A crash during step 3 leaves the
 * journal, which says exactly which renames still need doing: finish them. A
 * crash during step 2 itself leaves a torn journal that will not parse, which
 * reads as "commit point not reached" - the safe interpretation.
 */
import { parseDocument, serialiseDocument, type MaporaDocument } from '@mapora/core';
import { FORMAT_VERSION } from '@mapora/schema';
import type { FileStore } from './store.ts';

export const CONTAINER = {
  meta: 'meta.json',
  document: 'document.json',
  /** A single writer's merge state, as every save wrote it before ADR-0021 - still read. */
  crdtState: 'crdt/state.loro',
  /** Where every writer's merge state is: one file per save, never rewritten. ADR-0021. */
  crdtDir: 'crdt',
  journalDir: 'journal',
} as const;

const TMP_MARKER = '.tmp-';
const GENERATOR = 'mapora/0.0.0';

export interface ContainerMeta {
  readonly formatVersion: string;
  readonly generation: number;
  readonly generator: string;
  readonly documentSha256: string;
  /**
   * The merge-state file saved with this document, under `crdt/` - absent
   * when the save kept none, as the CLI's do. ADR-0021.
   */
  readonly crdtState?: string;
}

export type Recovery = 'none' | 'rolled-forward' | 'rolled-back';

export interface OpenResult {
  readonly document: MaporaDocument;
  readonly crdtState: Uint8Array | undefined;
  /**
   * Every merge state in the container - each save's own file, and the old
   * single `state.loro` - by name. Merged together they are the map, whoever
   * wrote them; `crdtState` is the first, for a reader that wants one.
   */
  readonly crdtStates: readonly { readonly name: string; readonly bytes: Uint8Array }[];
  readonly meta: ContainerMeta;
  readonly recovery: Recovery;
  /**
   * `document.json` does not match the hash in `meta.json`, which means it was
   * edited outside Mapora - by hand, or by a git merge.
   *
   * This is not corruption. Per ADR-0003 it is a first-class input path: the
   * caller computes the structural diff and replays it into the CRDT as
   * operations authored by `local:file-edit`.
   */
  readonly externallyEdited: boolean;
}

interface JournalEntry {
  readonly tmp: string;
  readonly target: string;
  readonly sha256: string;
}

interface JournalRecord {
  readonly generation: number;
  readonly entries: readonly JournalEntry[];
}

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder('utf-8', { fatal: true });

async function sha256(bytes: Uint8Array): Promise<string> {
  // Copied into a fresh array so the buffer is a plain ArrayBuffer: WebCrypto
  // will not accept one that might be shared.
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function parentOf(path: string): string {
  const cut = path.lastIndexOf('/');
  return cut <= 0 ? '' : path.slice(0, cut);
}

/** Deterministic, with an explicit key order, like everything else we write. */
function encodeMeta(meta: ContainerMeta): Uint8Array {
  const ordered = {
    formatVersion: meta.formatVersion,
    generation: meta.generation,
    generator: meta.generator,
    documentSha256: meta.documentSha256,
    ...(meta.crdtState !== undefined ? { crdtState: meta.crdtState } : {}),
  };
  return utf8.encode(`${JSON.stringify(ordered, null, 2)}\n`);
}

function decodeMeta(bytes: Uint8Array): ContainerMeta {
  const value: unknown = JSON.parse(fromUtf8.decode(bytes));
  if (typeof value !== 'object' || value === null)
    throw new TypeError('meta.json is not an object');
  const raw = value as Record<string, unknown>;
  if (typeof raw['formatVersion'] !== 'string') throw new TypeError('meta.formatVersion');
  if (typeof raw['generation'] !== 'number') throw new TypeError('meta.generation');
  if (typeof raw['documentSha256'] !== 'string')
    throw new TypeError('meta.documentSha256');
  return {
    formatVersion: raw['formatVersion'],
    generation: raw['generation'],
    generator: typeof raw['generator'] === 'string' ? raw['generator'] : 'unknown',
    documentSha256: raw['documentSha256'],
    ...(typeof raw['crdtState'] === 'string' ? { crdtState: raw['crdtState'] } : {}),
  };
}

/** The container's meta.json as it is on disk now, or `undefined` when there is none yet. Reads nothing else, repairs nothing. */
export async function readMeta(store: FileStore): Promise<ContainerMeta | undefined> {
  const bytes = await store.read(CONTAINER.meta);
  return bytes === undefined ? undefined : decodeMeta(bytes);
}

async function journalRecords(store: FileStore): Promise<JournalRecord[]> {
  const names = await store.list(CONTAINER.journalDir);
  const records: JournalRecord[] = [];
  for (const name of names) {
    if (!name.startsWith('commit-') || !name.endsWith('.json')) continue;
    const bytes = await store.read(`${CONTAINER.journalDir}/${name}`);
    if (bytes === undefined) continue;
    try {
      const value: unknown = JSON.parse(fromUtf8.decode(bytes));
      const raw = value as { generation?: unknown; entries?: unknown };
      if (typeof raw.generation !== 'number' || !Array.isArray(raw.entries)) continue;
      records.push({
        generation: raw.generation,
        entries: raw.entries as JournalEntry[],
      });
    } catch {
      // A torn or unparseable journal means the commit point was never
      // reached. Ignoring it is the safe reading: we roll back instead.
      continue;
    }
  }
  return records.sort((a, b) => a.generation - b.generation);
}

/** Returns how many staged files were discarded. */
async function discardStaged(store: FileStore): Promise<number> {
  let discarded = 0;
  for (const dir of ['', 'crdt']) {
    for (const name of await store.list(dir)) {
      if (!name.includes(TMP_MARKER)) continue;
      await store.remove(dir === '' ? name : `${dir}/${name}`);
      discarded++;
    }
  }
  return discarded;
}

async function clearJournal(store: FileStore): Promise<void> {
  for (const name of await store.list(CONTAINER.journalDir)) {
    await store.remove(`${CONTAINER.journalDir}/${name}`);
  }
  await store.syncDir(CONTAINER.journalDir);
}

type EntryState = 'staged' | 'installed' | 'lost';

async function classify(store: FileStore, entry: JournalEntry): Promise<EntryState> {
  const staged = await store.read(entry.tmp);
  if (staged !== undefined && (await sha256(staged)) === entry.sha256) return 'staged';
  const installed = await store.read(entry.target);
  if (installed !== undefined && (await sha256(installed)) === entry.sha256)
    return 'installed';
  return 'lost';
}

/**
 * Bring an interrupted save to a conclusion.
 *
 * Returns what it had to do, which the UI surfaces: a user whose machine died
 * mid-save should be told their document was repaired, not left to wonder.
 */
export async function recoverContainer(store: FileStore): Promise<Recovery> {
  const records = await journalRecords(store);
  if (records.length === 0) {
    // No journal means the commit point was never reached - including the case
    // of a journal so torn it will not parse. Any staged files are from a save
    // that died early; discarding them is the roll-back, and it is worth
    // reporting, because the user's last save did not happen.
    const discarded = await discardStaged(store);
    await clearJournal(store);
    return discarded > 0 ? 'rolled-back' : 'none';
  }

  const record = records[records.length - 1]!;
  const states = await Promise.all(record.entries.map((entry) => classify(store, entry)));

  if (states.includes('lost')) {
    if (states.includes('installed')) {
      // Unreachable under this protocol: staged files are only removed during a
      // roll-back, and a roll-back only happens when nothing is installed. If
      // it ever happens, say so loudly rather than install a hybrid document.
      throw new Error(
        'container is in an unrecoverable state: part of a committed save is installed and part is missing',
      );
    }
    await discardStaged(store);
    await clearJournal(store);
    return 'rolled-back';
  }

  for (const [i, entry] of record.entries.entries()) {
    if (states[i] === 'staged') {
      await store.rename(entry.tmp, entry.target);
      await store.syncDir(parentOf(entry.target));
    }
  }
  await discardStaged(store);
  await clearJournal(store);
  return 'rolled-forward';
}

/** The merge-state files in a container, by name: `*.loro` in `crdt/`, staged ones aside. */
export async function crdtStateNames(store: FileStore): Promise<string[]> {
  return (await store.list(CONTAINER.crdtDir))
    .filter((name) => name.endsWith('.loro') && !name.includes(TMP_MARKER))
    .sort();
}

/**
 * The name a save gives its merge state: the writer, its save count, and the
 * start of the hash of the document saved with it - so a reader can tell a
 * `document.json` one writer saved from one a person edited. ADR-0021.
 */
export function crdtStateName(
  writer: string,
  seq: number,
  documentSha256: string,
): string {
  return `${writer}-${seq}-${documentSha256.slice(0, 16)}.loro`;
}

/** Whether `documentSha256` is the document some merge state on disk was saved with. */
function savedWithSomeState(names: readonly string[], documentSha256: string): boolean {
  const mark = `-${documentSha256.slice(0, 16)}.loro`;
  return names.some((name) => name.endsWith(mark));
}

export async function openContainer(store: FileStore): Promise<OpenResult> {
  const recovery = await recoverContainer(store);

  const metaBytes = await store.read(CONTAINER.meta);
  if (metaBytes === undefined)
    throw new Error('not a .mapora container: meta.json is missing');
  const meta = decodeMeta(metaBytes);

  const documentBytes = await store.read(CONTAINER.document);
  if (documentBytes === undefined) throw new Error('container is missing document.json');
  const document = parseDocument(fromUtf8.decode(documentBytes));

  const names = await crdtStateNames(store);
  const crdtStates: { name: string; bytes: Uint8Array }[] = [];
  for (const name of names) {
    const bytes = await store.read(`${CONTAINER.crdtDir}/${name}`);
    if (bytes !== undefined) crdtStates.push({ name, bytes });
  }
  // Edited outside Mapora only if no writer saved this document: with
  // two writers, document.json and meta.json can each be the last of a
  // different save, and that is a stale document, not a person's edit.
  const documentSha = await sha256(documentBytes);
  const externallyEdited =
    documentSha !== meta.documentSha256 && !savedWithSomeState(names, documentSha);

  return {
    document,
    crdtState: crdtStates[0]?.bytes,
    crdtStates,
    meta,
    recovery,
    externallyEdited,
  };
}

/**
 * A container's committed document, READ ONLY: no recovery, no writes, no
 * merge state. For showing a map without opening it - a linked map shown in
 * place (ADR-0019). An interrupted save is left for whoever opens the map to
 * finish; what this reads is `document.json`, which the commit protocol only
 * ever replaces whole, so it is the last complete save either way.
 */
export async function peekContainer(store: FileStore): Promise<MaporaDocument> {
  const documentBytes = await store.read(CONTAINER.document);
  if (documentBytes === undefined) {
    throw new Error('not a .mapora container: document.json is missing');
  }
  return parseDocument(fromUtf8.decode(documentBytes));
}

export interface SaveOptions {
  readonly crdtState?: Uint8Array;
  readonly previous?: ContainerMeta;
  /**
   * Marks this writer's staged files and journal record, so two writers
   * saving the same generation at once do not write over each other's
   * staged files. See `SharedContainer`.
   */
  readonly writer?: string;
  /** The name `crdtState` is saved under in `crdt/` - see `crdtStateName`. Default `state.loro`. */
  readonly crdtFile?: string;
  /** Merge-state files to remove once this save is committed: ones its state already holds. */
  readonly crdtReplaces?: readonly string[];
}

export async function saveContainer(
  store: FileStore,
  document: MaporaDocument,
  options: SaveOptions = {},
): Promise<ContainerMeta> {
  const generation = (options.previous?.generation ?? 0) + 1;
  const documentBytes = utf8.encode(serialiseDocument(document));
  const meta: ContainerMeta = {
    formatVersion:
      document.formatVersion === '' ? FORMAT_VERSION : document.formatVersion,
    generation,
    generator: GENERATOR,
    documentSha256: await sha256(documentBytes),
    ...(options.crdtState !== undefined && options.crdtFile !== undefined
      ? { crdtState: options.crdtFile }
      : {}),
  };

  const payloads: { target: string; bytes: Uint8Array }[] = [
    { target: CONTAINER.document, bytes: documentBytes },
  ];
  if (options.crdtState !== undefined) {
    const target =
      options.crdtFile === undefined
        ? CONTAINER.crdtState
        : `${CONTAINER.crdtDir}/${options.crdtFile}`;
    payloads.push({ target, bytes: options.crdtState });
  }
  // meta.json last: it is the file that claims the others are present.
  payloads.push({ target: CONTAINER.meta, bytes: encodeMeta(meta) });

  const mark =
    options.writer === undefined ? `${generation}` : `${generation}-${options.writer}`;
  const entries: JournalEntry[] = [];
  for (const { target, bytes } of payloads) {
    const tmp = `${target}${TMP_MARKER}${mark}`;
    await store.write(tmp, bytes);
    entries.push({ tmp, target, sha256: await sha256(bytes) });
  }
  for (const dir of new Set(entries.map((e) => parentOf(e.tmp)))) {
    await store.syncDir(dir);
  }

  // ---- COMMIT POINT ----
  const record: JournalRecord = { generation, entries };
  const recordPath = `${CONTAINER.journalDir}/commit-${mark}.json`;
  await store.write(recordPath, utf8.encode(`${JSON.stringify(record, null, 2)}\n`));
  await store.syncDir(CONTAINER.journalDir);
  // ----------------------

  for (const entry of entries) {
    await store.rename(entry.tmp, entry.target);
    await store.syncDir(parentOf(entry.target));
  }

  // Only this save's record: another writer may be part way through its own.
  // Records a crash left behind are recovery's, when the container is opened.
  await store.remove(recordPath);
  await store.syncDir(CONTAINER.journalDir);

  // After the commit, never before: until then the old states are the map.
  const replaced = (options.crdtReplaces ?? []).filter(
    (name) =>
      `${CONTAINER.crdtDir}/${name}` !== `${CONTAINER.crdtDir}/${options.crdtFile ?? ''}`,
  );
  for (const name of replaced) await store.remove(`${CONTAINER.crdtDir}/${name}`);
  if (replaced.length > 0) await store.syncDir(CONTAINER.crdtDir);
  return meta;
}
