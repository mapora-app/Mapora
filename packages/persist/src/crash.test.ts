/**
 * Gate 5 - crash safety. See docs/08-quality-gates.md.
 *
 * The property: after a crash at ANY point during a save, the container opens,
 * and it holds either the previous document or the new one. Never a mixture.
 *
 * The hybrid detector is `externallyEdited === false`. `meta.json` carries the
 * hash of `document.json`, so if one of the two landed from the new save and the
 * other did not, the hash disagrees and the flag flips. A hybrid cannot hide.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { documentIdFromBytes, serialiseDocument, topicIdFromBytes } from '@mapora/core';
import type { MaporaDocument, FractionalIndex } from '@mapora/core';
import { openContainer, recoverContainer, saveContainer } from './container.ts';
import {
  FaultStore,
  MemoryStore,
  SimulatedCrash,
  TornWriteStore,
  type FileStore,
} from './store.ts';
import { NodeFileStore } from './node-store.ts';

function documentWith(text: string): MaporaDocument {
  const root = topicIdFromBytes(new Uint8Array(16));
  return {
    formatVersion: '0.1.0',
    id: documentIdFromBytes(new Uint8Array(16)),
    root,
    topics: [
      {
        id: root,
        parent: null,
        order: '0000' as FractionalIndex,
        text: [{ t: text }],
        type: 'topic',
      },
    ],
  };
}

const OLD = documentWith('the previous version');
const NEW = documentWith('the new version, which is deliberately a different length');
const OLD_BYTES = serialiseDocument(OLD);
const NEW_BYTES = serialiseDocument(NEW);

/** Save the baseline, then return a store holding generation 1. */
async function baseline(): Promise<{ store: MemoryStore; generation: number }> {
  const store = new MemoryStore();
  const meta = await saveContainer(store, OLD, { crdtState: new Uint8Array([9, 9]) });
  return { store, generation: meta.generation };
}

async function assertOldOrNew(store: FileStore, context: string): Promise<string> {
  const opened = await openContainer(store);
  const bytes = serialiseDocument(opened.document);

  if (bytes !== OLD_BYTES && bytes !== NEW_BYTES) {
    throw new Error(`${context}: document is neither the old nor the new version`);
  }
  if (opened.externallyEdited) {
    throw new Error(
      `${context}: meta.json and document.json disagree - this is a HYBRID, ` +
        `recovery was incorrect (recovery=${opened.recovery})`,
    );
  }
  return bytes;
}

/** How many mutating operations a save performs, so the sweep can cover them all. */
async function operationCount(): Promise<number> {
  const { store, generation } = await baseline();
  const counter = new FaultStore(store, Number.MAX_SAFE_INTEGER);
  await saveContainer(counter, NEW, {
    crdtState: new Uint8Array([7]),
    previous: { formatVersion: '0.1.0', generation, generator: 'x', documentSha256: 'x' },
  });
  return counter.operations;
}

describe('gate 5 - crash during save', () => {
  it('survives a crash at every single mutating operation', async () => {
    const total = await operationCount();
    expect(total).toBeGreaterThan(5);

    const outcomes = { old: 0, new: 0 };
    for (let failAt = 1; failAt <= total; failAt++) {
      const { store, generation } = await baseline();
      const faulty = new FaultStore(store, failAt);

      await expect(
        saveContainer(faulty, NEW, {
          crdtState: new Uint8Array([7]),
          previous: {
            formatVersion: '0.1.0',
            generation,
            generator: 'x',
            documentSha256: 'x',
          },
        }),
      ).rejects.toBeInstanceOf(SimulatedCrash);

      const bytes = await assertOldOrNew(store, `crash at operation ${failAt}/${total}`);
      if (bytes === OLD_BYTES) outcomes.old++;
      else outcomes.new++;
    }

    // Both outcomes must actually occur, or the commit point is in the wrong
    // place: all-old would mean nothing ever commits, all-new would mean the
    // old version is destroyed before the new one is safe.
    expect(outcomes.old).toBeGreaterThan(0);
    expect(outcomes.new).toBeGreaterThan(0);
  }, 120_000);

  it('survives a torn write at every write', async () => {
    const total = await operationCount();
    for (let tearAt = 1; tearAt <= total; tearAt++) {
      const { store, generation } = await baseline();
      const torn = new TornWriteStore(store, tearAt);
      try {
        await saveContainer(torn, NEW, {
          crdtState: new Uint8Array([7]),
          previous: {
            formatVersion: '0.1.0',
            generation,
            generator: 'x',
            documentSha256: 'x',
          },
        });
      } catch (error) {
        if (!(error instanceof SimulatedCrash)) throw error;
      }
      await assertOldOrNew(store, `torn write ${tearAt}`);
    }
  }, 120_000);

  /**
   * The second crash. A machine that died mid-save can die again during the
   * repair, so recovery has to be idempotent and interruptible too.
   */
  it('survives a crash during recovery itself', async () => {
    const total = await operationCount();
    for (let failAt = 1; failAt <= total; failAt++) {
      const { store, generation } = await baseline();
      const faulty = new FaultStore(store, failAt);
      await expect(
        saveContainer(faulty, NEW, {
          crdtState: new Uint8Array([7]),
          previous: {
            formatVersion: '0.1.0',
            generation,
            generator: 'x',
            documentSha256: 'x',
          },
        }),
      ).rejects.toBeInstanceOf(SimulatedCrash);

      // Now interrupt the repair at each of its own operations.
      for (let recoverFailAt = 1; recoverFailAt <= 6; recoverFailAt++) {
        const attempt = store.snapshot();
        try {
          await recoverContainer(new FaultStore(attempt, recoverFailAt));
        } catch (error) {
          if (!(error instanceof SimulatedCrash)) throw error;
        }
        await assertOldOrNew(
          attempt,
          `crash ${failAt} then recovery crash ${recoverFailAt}`,
        );
      }
    }
  }, 180_000);

  it('reports what it had to do, so the user can be told', async () => {
    const total = await operationCount();
    const seen = new Set<string>();
    for (let failAt = 1; failAt <= total; failAt++) {
      const { store, generation } = await baseline();
      try {
        await saveContainer(new FaultStore(store, failAt), NEW, {
          crdtState: new Uint8Array([7]),
          previous: {
            formatVersion: '0.1.0',
            generation,
            generator: 'x',
            documentSha256: 'x',
          },
        });
      } catch {
        /* expected */
      }
      seen.add((await openContainer(store)).recovery);
    }
    // Crashing before the commit point discards the staged save (rolled-back);
    // crashing after it completes the save (rolled-forward). Both must occur,
    // or the commit point is in the wrong place.
    expect(seen).toContain('rolled-back');
    expect(seen).toContain('rolled-forward');
  }, 120_000);

  /**
   * The defensive branch: a journal naming a staged file that is not there and
   * was never installed. A crash cannot produce this - staged files are only
   * removed during a roll-back, and a roll-back only happens when nothing is
   * installed - so it is tested directly rather than left as dead code.
   */
  it('rolls back a committed journal whose staged files have vanished', async () => {
    const { store } = await baseline();
    const utf8 = new TextEncoder();
    await store.write(
      'journal/commit-99.json',
      utf8.encode(
        JSON.stringify({
          generation: 99,
          entries: [
            {
              tmp: 'document.json.tmp-99',
              target: 'document.json',
              sha256: 'f'.repeat(64),
            },
          ],
        }),
      ),
    );
    const opened = await openContainer(store);
    expect(opened.recovery).toBe('rolled-back');
    expect(serialiseDocument(opened.document)).toBe(OLD_BYTES);
    expect(opened.externallyEdited).toBe(false);
  });

  /**
   * A staged file that is PRESENT but corrupt, with a valid journal. A crash
   * cannot produce this either - the journal is written after the payloads, so a
   * torn payload leaves no journal - but bit rot or a filesystem that reordered
   * the writes can. Without the hash check, recovery would install the corrupt
   * bytes over a perfectly good document.
   */
  it('rolls back rather than install a corrupt staged file', async () => {
    const { store } = await baseline();
    const utf8 = new TextEncoder();
    await store.write('document.json.tmp-97', utf8.encode('{ truncated nonsen'));
    await store.write(
      'journal/commit-97.json',
      utf8.encode(
        JSON.stringify({
          generation: 97,
          entries: [
            {
              tmp: 'document.json.tmp-97',
              target: 'document.json',
              sha256: 'a'.repeat(64),
            },
          ],
        }),
      ),
    );
    const opened = await openContainer(store);
    expect(opened.recovery).toBe('rolled-back');
    expect(serialiseDocument(opened.document)).toBe(OLD_BYTES);
    expect(opened.externallyEdited).toBe(false);
  });

  it('refuses to install a hybrid when a committed save is half installed', async () => {
    const { store } = await baseline();
    const utf8 = new TextEncoder();
    // A journal with two entries: one already installed, one gone. Unreachable
    // via the protocol; it must fail loudly rather than guess.
    const installed = await store.read('document.json');
    const hash = [
      ...new Uint8Array(
        await crypto.subtle.digest('SHA-256', new Uint8Array(installed!)),
      ),
    ]
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    await store.write(
      'journal/commit-98.json',
      utf8.encode(
        JSON.stringify({
          generation: 98,
          entries: [
            { tmp: 'document.json.tmp-98', target: 'document.json', sha256: hash },
            { tmp: 'meta.json.tmp-98', target: 'meta.json', sha256: 'e'.repeat(64) },
          ],
        }),
      ),
    );
    await expect(openContainer(store)).rejects.toThrow(/unrecoverable/);
  });
});

describe('gate 5 - on the real filesystem', () => {
  const made: string[] = [];

  afterAll(async () => {
    for (const dir of made) await rm(dir, { recursive: true, force: true });
  });

  async function tempContainer(): Promise<NodeFileStore> {
    const dir = await mkdtemp(join(tmpdir(), 'mapora-crash-'));
    made.push(dir);
    return new NodeFileStore(join(dir, 'map.mapora'));
  }

  it('round-trips through real files, with fsync', async () => {
    const store = await tempContainer();
    await saveContainer(store, OLD, { crdtState: new Uint8Array([1]) });
    const opened = await openContainer(store);
    expect(serialiseDocument(opened.document)).toBe(OLD_BYTES);
    expect(opened.externallyEdited).toBe(false);
  });

  /**
   * The in-memory sweep above is exhaustive but synthetic. This runs the same
   * property against real files so the fsync and rename paths are exercised,
   * at a handful of injection points rather than all of them.
   */
  it('survives crashes at real-filesystem injection points', async () => {
    for (const failAt of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const store = await tempContainer();
      const first = await saveContainer(store, OLD, { crdtState: new Uint8Array([1]) });
      try {
        await saveContainer(new FaultStore(store, failAt), NEW, {
          crdtState: new Uint8Array([2]),
          previous: first,
        });
      } catch (error) {
        if (!(error instanceof SimulatedCrash)) throw error;
      }
      await assertOldOrNew(store, `real fs crash at ${failAt}`);
    }
  }, 60_000);
});
