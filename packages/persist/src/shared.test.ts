import { describe, expect, it } from 'vitest';
import {
  apply,
  serialiseDocument,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
} from '@mapora/core';
import { openContainer, saveContainer } from './container.ts';
import { SharedContainer, type SharedWriter } from './shared.ts';
import { MemoryStore, type FileStore } from './store.ts';

const BASE = syntheticDocument({ topics: 1 });
const CTX = { actor: 'user:test' as ActorRef, at: '2026-11-02T10:00:00.000Z' as Instant };

/**
 * A stand-in for a CRDT replica: its state is a set of words and merging is
 * union - commutative and idempotent, all the protocol relies on. Its
 * document is the map with the words, sorted, as the root's name.
 */
class Words implements SharedWriter {
  readonly words = new Set<string>();
  readonly name: string;
  constructor(name: string) {
    this.name = name;
  }
  add(...words: string[]): this {
    for (const word of words) this.words.add(word);
    return this;
  }
  current() {
    return {
      document: Words.document([...this.words]),
      crdtState: new TextEncoder().encode(JSON.stringify([...this.words])),
    };
  }
  absorb(state: Uint8Array): void {
    for (const word of JSON.parse(new TextDecoder().decode(state)) as string[])
      this.words.add(word);
  }
  static document(words: string[]): MaporaDocument {
    const text = [...words].sort().join(',');
    const result = apply(
      BASE,
      [{ op: 'patchTopic', id: BASE.root, patch: { text: [{ t: text }] } }],
      CTX,
    );
    if (!result.ok) throw new Error(result.error.message);
    return result.document;
  }
}

/** What a writer opening the folder now would have: every merge state on disk, merged. */
async function everything(store: FileStore): Promise<string> {
  const reader = new Words('reader');
  for (const state of (await openContainer(store)).crdtStates) reader.absorb(state.bytes);
  return [...reader.words].sort().join(',');
}

/** Two writers that both opened the folder after `first` saved it. */
async function twoWriters() {
  const store = new MemoryStore();
  const first = new SharedContainer(store, new Words('1').add('start'));
  await first.save();
  const opened = await openContainer(store);
  const open = (name: string, word: string) => {
    const writer = new Words(name).add('start', word);
    return {
      writer,
      shared: new SharedContainer(store, writer, {
        meta: opened.meta,
        crdtStates: opened.crdtStates.map((s) => s.name),
      }),
    };
  };
  return { store, human: open('2', 'human'), agent: open('3', 'agent') };
}

describe('a map two writers save', () => {
  it("loses neither's changes, whichever saves first", async () => {
    const { store, human, agent } = await twoWriters();
    await agent.shared.save();
    await human.shared.save();
    expect(await everything(store)).toBe('agent,human,start');
    // The human's save took the agent's in, and wrote the merge.
    expect([...human.writer.words].sort()).toEqual(['agent', 'human', 'start']);
    // The agent sees the human's on its next look.
    expect(await agent.shared.refresh()).toBe(true);
    expect([...agent.writer.words].sort()).toEqual(['agent', 'human', 'start']);
    expect(await agent.shared.refresh()).toBe(false);
  });

  it('loses neither when both save at the same moment', async () => {
    const { store, human, agent } = await twoWriters();
    // The agent saves in the middle of the human's save: after the human
    // listed the folder, before its files are in place.
    let raced = false;
    const racing: FileStore = {
      read: (p) => store.read(p),
      write: async (p, b) => {
        await store.write(p, b);
        if (!raced && p.startsWith('journal/')) {
          raced = true;
          await agent.shared.save();
        }
      },
      rename: (a, b) => store.rename(a, b),
      remove: (p) => store.remove(p),
      list: (d) => store.list(d),
      syncDir: (d) => store.syncDir(d),
    };
    await new SharedContainer(racing, human.writer).save();
    expect(raced).toBe(true);
    expect(await everything(store)).toBe('agent,human,start');
  });

  it('keeps the folder small: a save removes the states it took in, and nothing it did not', async () => {
    const { store, human, agent } = await twoWriters();
    await agent.shared.save();
    await human.shared.save();
    expect((await openContainer(store)).crdtStates.map((s) => s.name)).toEqual([
      expect.stringMatching(/^2-1-[0-9a-f]{16}\.loro$/),
    ]);
    // A state another writer left since is taken in before it is removed.
    await store.write(
      'crdt/9-1-0000000000000000.loro',
      new TextEncoder().encode('["late"]'),
    );
    agent.writer.add('again');
    await agent.shared.save();
    expect(await everything(store)).toBe('again,agent,human,late,start');
    expect((await openContainer(store)).crdtStates).toHaveLength(1);
  });

  it('never removes a state saved after it last looked', async () => {
    const { store, human, agent } = await twoWriters();
    // The agent saves just after the human has listed crdt/ - too late to be taken in.
    let raced = false;
    const racing: FileStore = {
      read: (p) => store.read(p),
      write: (p, b) => store.write(p, b),
      rename: (a, b) => store.rename(a, b),
      remove: (p) => store.remove(p),
      list: async (d) => {
        const names = await store.list(d);
        if (!raced && d === 'crdt') {
          raced = true;
          await agent.shared.save();
        }
        return names;
      },
      syncDir: (d) => store.syncDir(d),
    };
    await new SharedContainer(racing, human.writer).save();
    expect(raced).toBe(true);
    expect(await everything(store)).toBe('agent,human,start');
  });

  it("removes its own journal record and never another writer's", async () => {
    const store = new MemoryStore();
    await store.write(
      'journal/commit-9-someone.json',
      new TextEncoder().encode('{"generation":9,"entries":[]}'),
    );
    await new SharedContainer(store, new Words('1').add('start')).save();
    expect(await store.list('journal')).toEqual(['commit-9-someone.json']);
    expect(store.paths().filter((p) => p.includes('.tmp-'))).toEqual([]);
  });

  it('refuses, rather than overwrites, a save that kept no merge state', async () => {
    const { store, human } = await twoWriters();
    const cli = await openContainer(store);
    await saveContainer(store, Words.document(['start', 'cli']), { previous: cli.meta });
    await expect(human.shared.save()).rejects.toThrow(/keeps no merge state/);
    expect((await openContainer(store)).document.topics[0]!.text[0]!.t).toBe('cli,start');
  });

  it("does not take one writer's document beside another's meta for a person's edit", async () => {
    const { store, human, agent } = await twoWriters();
    // The agent's save, made where the human's listing could not see it...
    const side = store.snapshot();
    const opened0 = await openContainer(side);
    await new SharedContainer(side, agent.writer, {
      meta: opened0.meta,
      crdtStates: opened0.crdtStates.map((s) => s.name),
    }).save();
    await human.shared.save();
    // ...its document.json and its state landing after the human's, its meta not.
    const agentState = (await side.list('crdt')).find((n) => n.startsWith('3-'))!;
    await store.write('document.json', (await side.read('document.json'))!);
    await store.write(`crdt/${agentState}`, (await side.read(`crdt/${agentState}`))!);
    const opened = await openContainer(store);
    expect(opened.externallyEdited).toBe(false);
    // A person's edit still reads as one.
    await store.write(
      'document.json',
      new TextEncoder().encode(serialiseDocument(Words.document(['typed']))),
    );
    expect((await openContainer(store)).externallyEdited).toBe(true);
  });

  it('reads the single state.loro every save wrote before, and replaces it', async () => {
    const store = new MemoryStore();
    const old = new Words('old').add('legacy');
    await saveContainer(store, old.current().document, {
      crdtState: old.current().crdtState,
    });
    expect((await openContainer(store)).crdtStates.map((s) => s.name)).toEqual([
      'state.loro',
    ]);
    const opened = await openContainer(store);
    const writer = new Words('5');
    for (const state of opened.crdtStates) writer.absorb(state.bytes);
    await new SharedContainer(store, writer.add('new'), {
      meta: opened.meta,
      crdtStates: ['state.loro'],
    }).save();
    expect((await openContainer(store)).crdtStates.map((s) => s.name)).toEqual([
      expect.stringMatching(/^5-1-/),
    ]);
    expect(await everything(store)).toBe('legacy,new');
  });
});
