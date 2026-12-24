/**
 * MapSession's saving rules, against an in-memory store and a clock the test
 * drives. The view is a fake: a session only needs five of MapView's members,
 * and none of them is a canvas.
 */
import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import {
  apply,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
} from '@mapora/core';
import {
  MemoryStore,
  SharedContainer,
  openContainer,
  saveContainer,
  type FileStore,
} from '@mapora/persist';
import type { Clock } from './autosave.ts';
import {
  MapSession,
  type MapSessionOptions,
  type NoticeKind,
  type SessionView,
} from './session.ts';

const NOW = '2026-10-22T10:00:00.000Z' as Instant;

class FakeView implements SessionView {
  document: MaporaDocument = syntheticDocument({ topics: 3 });
  dirty = false;
  crdtSnapshot(): Uint8Array {
    return new Uint8Array([1, 2, 3]);
  }
  markSaved(): void {
    this.dirty = false;
  }
  /** Another writer's merge state, as it arrived - the fake's map does not change. */
  readonly absorbed: Uint8Array[] = [];
  absorb(state: Uint8Array): boolean {
    this.absorbed.push(state);
    return false;
  }
  open(document: MaporaDocument): void {
    this.document = document;
    this.dirty = false;
  }
  /** What an edit does to a view: a new document, and dirty. */
  edit(text: string): void {
    const result = apply(
      this.document,
      [{ op: 'patchTopic', id: this.document.root, patch: { text: [{ t: text }] } }],
      { actor: 'user:test' as ActorRef, at: NOW },
    );
    if (!result.ok) throw new Error(result.error.message);
    this.document = result.document;
    this.dirty = true;
  }
}

/** Timers that fire only when told to. */
function manualClock(): { clock: Clock; fire: () => void; waiting: () => number } {
  const timers = new Map<number, () => void>();
  let next = 1;
  return {
    clock: {
      set: (run) => {
        const id = next++;
        timers.set(id, run);
        return id;
      },
      clear: (handle) => {
        timers.delete(handle as number);
      },
    },
    fire: () => {
      const due = [...timers.values()];
      timers.clear();
      for (const run of due) run();
    },
    waiting: () => timers.size,
  };
}

/** A store whose writes wait until released - a save caught mid-flight. */
class GatedStore implements FileStore {
  readonly inner = new MemoryStore();
  #gate: Promise<void> | undefined;
  #open: (() => void) | undefined;
  hold(): void {
    this.#gate = new Promise((resolve) => (this.#open = resolve));
  }
  release(): void {
    this.#open?.();
    this.#gate = undefined;
  }
  async write(path: string, bytes: Uint8Array): Promise<void> {
    if (this.#gate !== undefined) await this.#gate;
    return this.inner.write(path, bytes);
  }
  read = (path: string) => this.inner.read(path);
  rename = (from: string, to: string) => this.inner.rename(from, to);
  remove = (path: string) => this.inner.remove(path);
  list = (dir: string) => this.inner.list(dir);
  syncDir = (dir: string) => this.inner.syncDir(dir);
}

function setup(extra: Partial<MapSessionOptions> = {}): {
  view: FakeView;
  session: MapSession;
  timers: ReturnType<typeof manualClock>;
  notices: { text: string; kind: NoticeKind }[];
} {
  const view = new FakeView();
  const timers = manualClock();
  const notices: { text: string; kind: NoticeKind }[] = [];
  const session = new MapSession({
    view: view as unknown as SessionView,
    peer: '1',
    now: () => NOW,
    notice: (text, kind) => notices.push({ text, kind }),
    onTitle: () => undefined,
    clock: timers.clock,
    ...extra,
  });
  return { view, session, timers, notices };
}

const generationOf = async (store: FileStore): Promise<number> =>
  (await openContainer(store)).meta.generation;

/** A one-topic map - or, with `subtopics`, a root over those. */
function mmap(subtopics = ''): Uint8Array {
  const xml =
    '<?xml version="1.0" encoding="UTF-8" standalone="no"?>' +
    '<ap:Map OId="AAAAAAAAAAAAAAAAAAAAAA==" xmlns:ap="http://schemas.mindjet.com/MindManager/Application/2003">' +
    '<ap:OneTopic><ap:Topic OId="pwAAAABcAAAAAGUAAAAAEw=="><ap:Text PlainText="Plan"/>' +
    (subtopics === '' ? '' : `<ap:SubTopics>${subtopics}</ap:SubTopics>`) +
    '</ap:Topic></ap:OneTopic>' +
    '</ap:Map>';
  return zipSync({ 'Document.xml': strToU8(xml) });
}

describe('autosave', () => {
  // Never creates a container: the shell would make a folder beside the
  // .mmap unasked, and the browser would open a picker mid-typing.
  it('does nothing for a map that has never been saved - even one with somewhere to go', () => {
    const { view, session, timers } = setup();
    const beside = new MemoryStore();
    session.importMmap(mmap(), 'Plan.mmap', beside); // the shell's case: a store, no container
    view.edit('changed');
    session.changed();
    expect(session.autosaving).toBe(false);
    expect(timers.waiting()).toBe(0);
  });

  it('after the first save, saves once the user pauses - quietly', async () => {
    const { view, session, timers, notices } = setup();
    const store = new MemoryStore();
    await session.saveAs(async () => ({ store, name: 'Plan.mapora' }));
    expect(await generationOf(store)).toBe(1);
    expect(session.autosaving).toBe(true);

    for (const text of ['a', 'ab', 'abc']) {
      view.edit(text);
      session.changed();
    }
    expect(timers.waiting()).toBe(1); // one pause, one save
    const said = notices.length;
    timers.fire();
    await session.flush();

    expect(await generationOf(store)).toBe(2);
    expect(view.dirty).toBe(false);
    expect(notices.slice(said)).toEqual([]); // quiet: the dirty mark is enough
  });

  it('typing during a save leaves the map unsaved, and the next autosave catches up', async () => {
    const { view, session, timers } = setup();
    const store = new GatedStore();
    await session.saveAs(async () => ({ store, name: 'Plan.mapora' }));

    view.edit('one');
    session.changed();
    store.hold();
    timers.fire();
    // Let the save START - take its snapshot of 'one' - and stall on the disk.
    // Typing before this would land ahead of the snapshot, and the race this
    // test exists for would never happen: an earlier version did exactly that,
    // and a save that marked unsaved typing as saved still passed.
    await new Promise((resolve) => setTimeout(resolve, 0));
    view.edit('two'); // typed while it writes
    session.changed();
    store.release();
    // The first save FINISHES before the next pause's timer fires - the order
    // it happens in for real. A save that marked 'two' as saved here would
    // leave the timer nothing dirty to save, and 'two' would never reach disk
    // while the title said it had. (Flushing straight away instead queued the
    // second save before the first had finished, and hid exactly that.)
    await session.settled();
    timers.fire();
    await session.flush();

    // The first save wrote 'one'; marking that saved would have lost 'two'.
    const saved = (await openContainer(store)).document;
    expect(saved.topics.find((t) => t.id === saved.root)!.text[0]!.t).toBe('two');
    expect(view.dirty).toBe(false);
  });

  // Two saves at once would both write generation N+1 over each other.
  it('never lets a save overlap another', async () => {
    const { view, session, timers } = setup();
    const store = new GatedStore();
    await session.saveAs(async () => ({ store, name: 'Plan.mapora' }));

    view.edit('one');
    session.changed();
    store.hold();
    timers.fire(); // autosave starts and stalls
    view.edit('two');
    const manual = session.save(async () => null); // Ctrl+S meanwhile
    store.release();
    expect(await manual).toBe(true);
    await session.flush();
    expect(await generationOf(store)).toBe(3); // 1, then two distinct saves
  });

  it('a save finishing after another map is opened does not hand it the wrong generation', async () => {
    const { view, session, timers } = setup();
    const first = new GatedStore();
    await session.saveAs(async () => ({ store: first, name: 'A.mapora' }));

    const second = new MemoryStore();
    let meta = await saveContainer(second, syntheticDocument({ topics: 2 }));
    for (let i = 0; i < 4; i++)
      meta = await saveContainer(second, syntheticDocument({ topics: 2 }), {
        previous: meta,
      });
    expect(meta.generation).toBe(5);

    view.edit('A edited');
    session.changed();
    first.hold();
    timers.fire(); // A's autosave stalls
    const opening = session.openContainer({ store: second, name: 'B.mapora' });
    first.release();
    await opening;

    view.edit('B edited');
    await session.save(async () => null);
    expect(await generationOf(second)).toBe(6); // B's own next, not A's
  });

  // Opening a container waits for saves to finish; importing a .mmap does not.
  // A save landing after an import must not give the imported map the old
  // map's generation - that would switch autosave on, and the next pause
  // would create a container nobody asked for.
  it('a save finishing after an import does not make the import autosave', async () => {
    const { view, session, timers } = setup();
    const first = new GatedStore();
    await session.saveAs(async () => ({ store: first, name: 'A.mapora' }));

    view.edit('A edited');
    session.changed();
    first.hold();
    timers.fire();
    await new Promise((resolve) => setTimeout(resolve, 0)); // A's save is writing
    const beside = new MemoryStore();
    session.importMmap(mmap(), 'Plan.mmap', beside);
    first.release();
    await session.flush();

    expect(session.autosaving).toBe(false);
    view.edit('imported, edited');
    session.changed();
    timers.fire();
    await session.flush();
    expect(await beside.read('meta.json')).toBeUndefined(); // nothing created
  });

  it('a failing autosave says so once, not at every pause', async () => {
    const { view, session, timers, notices } = setup();
    const store = new MemoryStore();
    await session.saveAs(async () => ({ store, name: 'Plan.mapora' }));
    store.write = async () => {
      throw new Error('disk full');
    };
    for (let i = 0; i < 3; i++) {
      view.edit(`try ${i}`);
      session.changed();
      timers.fire();
      await session.flush();
    }
    expect(notices.filter((n) => /Autosave failed/.test(n.text))).toHaveLength(1);
  });

  it('autosaveMs 0 turns it off', async () => {
    const view = new FakeView();
    const session = new MapSession({
      view: view as unknown as SessionView,
      peer: '1',
      now: () => NOW,
      notice: () => undefined,
      onTitle: () => undefined,
      autosaveMs: 0,
    });
    await session.saveAs(async () => ({ store: new MemoryStore(), name: 'x' }));
    expect(session.autosaving).toBe(false);
  });
});

describe('an edit a control is still holding', () => {
  const rootText = (doc: MaporaDocument): string =>
    doc.topics
      .find((t) => t.id === doc.root)!
      .text.map((r) => r.t)
      .join('');

  // The note being typed reaches the document on a pause or on leaving the
  // box. Ctrl+S mid-sentence does neither.
  it('is in the document before a save, an autosave or a flush reads it', async () => {
    let held: string | undefined;
    const ref: { session?: MapSession } = {};
    const { view, session, timers } = setup({
      commitPending: () => {
        if (held === undefined) return;
        view.edit(held);
        held = undefined;
        ref.session?.changed(); // what MapView's onChange does
      },
    });
    ref.session = session;
    const store = new MemoryStore();

    held = 'typed before the first save';
    await session.saveAs(async () => ({ store, name: 'Plan.mapora' }));
    expect(rootText((await openContainer(store)).document)).toBe(
      'typed before the first save',
    );

    held = 'typed before Ctrl+S';
    await session.save(async () => null);
    expect(rootText((await openContainer(store)).document)).toBe('typed before Ctrl+S');

    held = 'typed as the window closed';
    await session.flush();
    expect(rootText((await openContainer(store)).document)).toBe(
      'typed as the window closed',
    );

    // The autosave on its own - `flush` would commit the note itself.
    view.edit('an edit');
    session.changed();
    held = 'typed after it';
    timers.fire();
    await session.settled();
    expect(rootText((await openContainer(store)).document)).toBe('typed after it');
    expect(view.dirty).toBe(false);
  });

  it('lands in the map being left, before another opens', async () => {
    const order: string[] = [];
    const { view, session } = setup({ commitPending: () => order.push('commit') });
    const open = view.open.bind(view);
    view.open = (document: MaporaDocument) => {
      order.push('open');
      open(document);
    };
    session.importMmap(mmap(), 'Plan.mmap');
    const store = new MemoryStore();
    await saveContainer(store, syntheticDocument({ topics: 2 }));
    await session.openContainer({ store, name: 'Other.mapora' });
    expect(order).toEqual(['commit', 'open', 'commit', 'open']);
  });
});

describe('a new map', () => {
  it('starts unsaved, with nowhere to save - the first save asks where', async () => {
    const { view, session, timers } = setup();
    // An imported map, saved: a report to forget, and a folder it saves to.
    session.importMmap(mmap(), 'Other.mmap');
    const old = new MemoryStore();
    await session.saveAs(async () => ({ store: old, name: 'Other.mapora' }));
    expect(session.importReport).toBeDefined();
    expect(session.store).toBe(old);

    const blank = syntheticDocument({ topics: 1 });
    session.newMap(blank);
    expect(view.document).toBe(blank);
    expect(session.name).toBe('New map');
    expect(session.store).toBeUndefined();
    expect(session.importReport).toBeUndefined();

    // Edits do not autosave into the map that was open before...
    view.edit('fresh');
    session.changed();
    expect(session.autosaving).toBe(false);
    expect(timers.waiting()).toBe(0);
    // ...and Save asks.
    const asked: string[] = [];
    const store = new MemoryStore();
    await session.save(async (suggested) => {
      asked.push(suggested);
      return { store, name: 'Fresh.mapora' };
    });
    expect(asked).toEqual(['New map']);
    expect(await generationOf(store)).toBe(1);
    expect(await generationOf(old)).toBe(1);
  });

  it('takes a note still being typed into the map being left', () => {
    const committedInto: MaporaDocument[] = [];
    const { view, session } = setup({
      commitPending: () => committedInto.push(view.document),
    });
    const leaving = view.document;
    session.newMap(syntheticDocument({ topics: 1 }));
    expect(committedInto).toEqual([leaving]);
    expect(committedInto[0]).toBe(leaving);
  });
});

describe('opening a MindManager map', () => {
  it('says nothing when everything came across, and keeps the report for whoever asks', () => {
    const { session, notices } = setup();
    session.importMmap(mmap(), 'Plan.mmap');
    // The report used to be announced across the top of every map opened.
    expect(notices.filter((n) => n.text !== '')).toEqual([]);
    expect(session.importReport).toMatch(/topics: 1/);
  });

  it('warns - and only then - when something in the file is not in the map', () => {
    const { session, notices } = setup();
    const same =
      '<ap:Topic OId="qwAAAABcAAAAAGUAAAAAEw=="><ap:Text PlainText="Twice"/></ap:Topic>';
    session.importMmap(mmap(same + same), 'Dup.mmap');
    expect(notices.at(-1)?.kind).toBe('warn');
    expect(notices.at(-1)?.text).toMatch(
      /^1 topic or link in "Dup\.mmap" could not be imported/,
    );
    expect(session.importReport).toMatch(/duplicate OId/);
  });

  it('has no report for a map that was not imported', async () => {
    const { session } = setup();
    session.importMmap(mmap(), 'Plan.mmap');
    const store = new MemoryStore();
    await saveContainer(store, syntheticDocument({ topics: 2 }));
    await session.openContainer({ store, name: 'Other.mapora' });
    expect(session.importReport).toBeUndefined();
  });
});

describe("a map's pictures and attachments", () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  /** The view's map, its root now carrying the file named `name` as a picture. */
  function pictured(view: FakeView, name: string): void {
    const result = apply(
      view.document,
      [
        {
          op: 'patchTopic',
          id: view.document.root,
          patch: { image: { sha256: name, type: 'image/png', width: 10, height: 10 } },
        },
      ],
      { actor: 'user:test' as ActorRef, at: NOW },
    );
    if (!result.ok) throw new Error(result.error.message);
    view.document = result.document;
    view.dirty = true;
  }
  const files = async (store: FileStore) =>
    (await store.list('assets')).filter((n) => !n.startsWith('.'));

  it('go into the folder as soon as they are added, when the map has one', async () => {
    const { session } = setup();
    const store = new MemoryStore();
    await saveContainer(store, syntheticDocument({ topics: 2 }));
    await session.openContainer({ store, name: 'Plan.mapora' });
    const name = await session.addFile(bytes('picture'));
    expect(await files(store)).toEqual([name]);
    expect(new TextDecoder().decode(await session.readFile(name))).toBe('picture');
  });

  it("wait for a new map's first save - and are in its folder before the map is", async () => {
    const { view, session } = setup();
    session.newMap(syntheticDocument({ topics: 2 }));
    const name = await session.addFile(bytes('picture'));
    pictured(view, name);
    expect(new TextDecoder().decode(await session.readFile(name))).toBe('picture');

    const store = new MemoryStore();
    const order: string[] = [];
    const watched: FileStore = {
      read: (p) => store.read(p),
      write: (p, b) => {
        order.push(p);
        return store.write(p, b);
      },
      rename: (a, b) => store.rename(a, b),
      remove: (p) => store.remove(p),
      list: (d) => store.list(d),
      syncDir: (d) => store.syncDir(d),
    };
    expect(
      await session.save(() => Promise.resolve({ store: watched, name: 'New.mapora' })),
    ).toBe(true);
    expect(await files(store)).toEqual([name]);
    // The picture's file is written before anything that refers to it.
    expect(order[0]).toBe(`assets/.tmp-${name}`);
  });

  it('come along to the folder a map is saved as', async () => {
    const { view, session } = setup();
    const first = new MemoryStore();
    await saveContainer(first, syntheticDocument({ topics: 2 }));
    await session.openContainer({ store: first, name: 'Plan.mapora' });
    view.document = (await openContainer(first)).document;
    const name = await session.addFile(bytes('picture'));
    pictured(view, name);
    const second = new MemoryStore();
    await session.saveAs(() => Promise.resolve({ store: second, name: 'Copy.mapora' }));
    expect(await files(second)).toEqual([name]);
  });

  it("are not another map's once it is opened", async () => {
    const { session } = setup();
    session.newMap(syntheticDocument({ topics: 2 }));
    const name = await session.addFile(bytes('picture'));
    session.newMap(syntheticDocument({ topics: 2 }));
    expect(await session.readFile(name)).toBeUndefined();
  });
});

describe('another writer saving the same map', () => {
  it('is taken in when looked for, once, and not counted as an edit here', async () => {
    const { view, session } = setup();
    const store = new MemoryStore();
    await saveContainer(store, syntheticDocument({ topics: 2 }));
    await session.openContainer({ store, name: 'Plan.mapora' });
    expect(await session.checkForChanges()).toBe(false);

    // An agent's save: its own merge state, under its own name.
    const opened = await openContainer(store);
    const agentState = new TextEncoder().encode('agent state');
    await new SharedContainer(
      store,
      {
        name: '77',
        current: () => ({ document: opened.document, crdtState: agentState }),
        absorb: () => undefined,
      },
      { meta: opened.meta, crdtStates: [] },
    ).save();

    expect(await session.checkForChanges()).toBe(true);
    expect(view.absorbed).toEqual([agentState]);
    expect(view.dirty).toBe(false);
    expect(await session.checkForChanges()).toBe(false);
  });
});
