import { describe, expect, it } from 'vitest';
import { serialiseDocument, topicIdFromBytes, documentIdFromBytes } from '@mapora/core';
import type { MaporaDocument, FractionalIndex } from '@mapora/core';
import { CONTAINER, openContainer, peekContainer, saveContainer } from './container.ts';
import { MemoryStore } from './store.ts';

function documentWith(text: string, seed = 0): MaporaDocument {
  const bytes = new Uint8Array(16);
  bytes[15] = seed;
  const root = topicIdFromBytes(bytes);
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

const utf8 = new TextEncoder();

describe('container round trip', () => {
  it('saves and reopens a document unchanged', async () => {
    const store = new MemoryStore();
    const doc = documentWith('Hello');
    const meta = await saveContainer(store, doc, {
      crdtState: new Uint8Array([1, 2, 3]),
    });

    const opened = await openContainer(store);
    expect(serialiseDocument(opened.document)).toBe(serialiseDocument(doc));
    expect(opened.crdtState).toEqual(new Uint8Array([1, 2, 3]));
    expect(opened.meta.generation).toBe(1);
    expect(opened.meta.formatVersion).toBe('0.1.0');
    expect(opened.recovery).toBe('none');
    expect(opened.externallyEdited).toBe(false);
    expect(meta.documentSha256).toHaveLength(64);
  });

  it('leaves no staging files or journal behind after a clean save', async () => {
    const store = new MemoryStore();
    await saveContainer(store, documentWith('Hello'));
    const leftovers = store
      .paths()
      .filter((p) => p.includes('.tmp-') || p.startsWith('journal/'));
    expect(leftovers).toEqual([]);
  });

  it('increments the generation across saves', async () => {
    const store = new MemoryStore();
    const first = await saveContainer(store, documentWith('one'));
    const second = await saveContainer(store, documentWith('two'), { previous: first });
    expect(second.generation).toBe(2);
    const opened = await openContainer(store);
    expect(opened.document.topics[0]?.text[0]?.t).toBe('two');
  });

  it('refuses a directory that is not a container', async () => {
    const store = new MemoryStore();
    await expect(openContainer(store)).rejects.toThrow(/meta\.json is missing/);
  });
});

describe('editing document.json outside Mapora (ADR-0003)', () => {
  it('is reported as an external edit, not corruption', async () => {
    const store = new MemoryStore();
    await saveContainer(store, documentWith('original'));

    // Someone opens document.json in a text editor, or git merges it.
    const edited = serialiseDocument(documentWith('edited by hand'));
    await store.write(CONTAINER.document, utf8.encode(edited));

    const opened = await openContainer(store);
    expect(opened.externallyEdited).toBe(true);
    expect(opened.document.topics[0]?.text[0]?.t).toBe('edited by hand');
  });

  it('does not flag an untouched document', async () => {
    const store = new MemoryStore();
    await saveContainer(store, documentWith('original'));
    expect((await openContainer(store)).externallyEdited).toBe(false);
  });
});

describe('peeking at a container', () => {
  it('reads the committed document and writes nothing - not even a recovery', async () => {
    const store = new MemoryStore();
    const first = await saveContainer(store, documentWith('one'));
    await saveContainer(store, documentWith('two'), { previous: first });
    // A save interrupted after its journal was written: opening would finish it.
    await store.write('journal/pending.json', utf8.encode('{"interrupted":true}'));
    const before = store.snapshot();
    const peeked = await peekContainer(store);
    expect(peeked.topics[0]!.text).toEqual([{ t: 'two' }]);
    for (const dir of ['', 'journal', 'crdt']) {
      expect(await store.list(dir)).toEqual(await before.list(dir));
    }
    expect(await store.read('journal/pending.json')).toEqual(
      await before.read('journal/pending.json'),
    );
  });

  it('says so when the folder is not a map', async () => {
    await expect(peekContainer(new MemoryStore())).rejects.toThrow(
      /not a .mapora container/,
    );
  });
});
