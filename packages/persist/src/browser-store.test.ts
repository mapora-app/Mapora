/**
 * `BrowserFileStore` under the real commit protocol, against a fake of the
 * browser's file API that can crash between any two of its own steps.
 *
 * Gate 5 crashes between `FileStore` operations. This store does several
 * browser calls inside one - a rename is a write, a swap and a delete - so it
 * is swept one level down: a crash at every mutating browser call of a save.
 */
import { describe, expect, it } from 'vitest';
import { serialiseDocument, syntheticDocument } from '@mapora/core';
import { BrowserFileStore } from './browser-store.ts';
import { openContainer, saveContainer } from './container.ts';
import { FakeDirectory } from './fake-fsa.ts';
import { SimulatedCrash } from './store.ts';

const OLD = syntheticDocument({ topics: 12 });
const NEW = syntheticDocument({ topics: 12, labelLength: 31 });
const OLD_BYTES = serialiseDocument(OLD);
const NEW_BYTES = serialiseDocument(NEW);
const STATE = new Uint8Array([7, 7, 7]);

async function swapFilesIn(dir: FakeDirectory): Promise<string[]> {
  const found: string[] = [];
  for (const [name, entry] of dir.entries) {
    if (name.endsWith('.crswap')) found.push(name);
    if (entry.kind === 'directory') found.push(...(await swapFilesIn(entry)));
  }
  return found;
}

describe('BrowserFileStore', () => {
  it('saves, reopens, and saves again over the existing files', async () => {
    const root = new FakeDirectory();
    const store = new BrowserFileStore(root);
    const first = await saveContainer(store, OLD, { crdtState: STATE });
    const second = await saveContainer(store, NEW, { crdtState: STATE, previous: first });

    const opened = await openContainer(new BrowserFileStore(root));
    expect(serialiseDocument(opened.document)).toBe(NEW_BYTES);
    expect(opened.meta.generation).toBe(second.generation);
    expect(opened.crdtState).toEqual(STATE);
    expect(opened.recovery).toBe('none');
    expect(opened.externallyEdited).toBe(false);
    // Staged files and the journal are gone after a clean save.
    expect([...root.entries.keys()].sort()).toEqual([
      'crdt',
      'document.json',
      'journal',
      'meta.json',
    ]);
  });

  // The property gate 5 holds every store to, swept at THIS store's own steps.
  it('after a crash at any browser call of a save, opens the old document or the new - never a mix', async () => {
    const probe = new FakeDirectory();
    const first = await saveContainer(new BrowserFileStore(probe), OLD, {
      crdtState: STATE,
    });
    const before = probe.calls;
    await saveContainer(new BrowserFileStore(probe), NEW, {
      crdtState: STATE,
      previous: first,
    });
    const steps = probe.calls - before;
    expect(steps).toBeGreaterThan(20); // a real sweep, not a token one

    const seen = new Set<string>();
    for (let crashAt = 1; crashAt <= steps; crashAt++) {
      const root = new FakeDirectory();
      const meta = await saveContainer(new BrowserFileStore(root), OLD, {
        crdtState: STATE,
      });
      root.crashAfter(crashAt);
      await expect(
        saveContainer(new BrowserFileStore(root), NEW, {
          crdtState: STATE,
          previous: meta,
        }),
        `crash at step ${crashAt}`,
      ).rejects.toBeInstanceOf(SimulatedCrash);
      root.disarm();

      const opened = await openContainer(new BrowserFileStore(root));
      const bytes = serialiseDocument(opened.document);
      expect([OLD_BYTES, NEW_BYTES], `crash at step ${crashAt}`).toContain(bytes);
      // meta.json carries the hash of document.json: a mix cannot hide.
      expect(opened.externallyEdited, `crash at step ${crashAt}: hybrid`).toBe(false);
      seen.add(bytes === NEW_BYTES ? 'new' : 'old');

      // And the container is usable afterwards, not merely readable.
      await saveContainer(new BrowserFileStore(root), NEW, {
        crdtState: STATE,
        previous: opened.meta,
      });
      expect(
        serialiseDocument((await openContainer(new BrowserFileStore(root))).document),
      ).toBe(NEW_BYTES);
    }
    // Both outcomes occur, or the sweep never crossed the commit point.
    expect(seen).toEqual(new Set(['old', 'new']));
  });

  it('never lists the swap file a crashed write leaves behind', async () => {
    const root = new FakeDirectory();
    const store = new BrowserFileStore(root);
    await store.write('a.json', new Uint8Array([1]));
    root.crashAfter(3); // open for writing, write, then crash at close
    await expect(store.write('a.json', new Uint8Array([2]))).rejects.toBeInstanceOf(
      SimulatedCrash,
    );
    root.disarm();

    expect(await swapFilesIn(root)).toEqual(['a.json.crswap']);
    expect(await store.list('')).toEqual(['a.json']);
    expect(await store.read('a.json')).toEqual(new Uint8Array([1])); // untouched
  });

  it('treats absence as absence, and removing what is gone as done', async () => {
    const root = new FakeDirectory();
    const store = new BrowserFileStore(root);
    await store.write('journal/commit-1.json', new Uint8Array([1]));
    expect(await store.read('nope.json')).toBeUndefined();
    expect(await store.read('missing/dir/file')).toBeUndefined();
    expect(await store.read('journal')).toBeUndefined(); // a folder, not a file
    expect(await store.list('missing')).toEqual([]);
    await store.remove('nope.json');
    await store.remove('journal');
    expect(await store.list('')).toEqual([]);
  });

  it('refuses any path that is not plainly inside the container', async () => {
    const store = new BrowserFileStore(new FakeDirectory());
    for (const path of ['../escape.json', 'a/../../b', '/abs.json', 'a//b', './x']) {
      await expect(store.write(path, new Uint8Array([1])), path).rejects.toThrow(
        /refusing path/,
      );
    }
  });
});
