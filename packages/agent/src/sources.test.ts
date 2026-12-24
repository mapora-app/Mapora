/** Recording what a topic was written from, and finding what changed since (ADR-0035). */
import { describe, expect, it } from 'vitest';
import {
  apply,
  syntheticDocument,
  type ActorRef,
  type Instant,
  type TopicId,
} from '@mapora/core';
import { loroFactory, randomPeer } from '@mapora/crdt';
import { MemoryStore, SharedContainer } from '@mapora/persist';
import type { FileState, ProjectFiles } from './sources.ts';
import { callTool } from './tools.ts';
import { AgentWorkspace, type AgentLevel } from './workspace.ts';

const AT = '2026-12-22T10:00:00.000Z' as Instant;
const hash = (c: string) => c.repeat(64);

/** A project with files to change, and a count of how often each was read. */
class Files implements ProjectFiles {
  readonly now = new Map<string, FileState>();
  readonly reads: string[] = [];
  set(path: string, c: string) {
    this.now.set(path, { kind: 'file', sha256: hash(c) });
  }
  state(path: string): Promise<FileState> {
    this.reads.push(path);
    return Promise.resolve(this.now.get(path) ?? { kind: 'missing' });
  }
}

async function start(level: AgentLevel = 'write', files: Files | null = new Files()) {
  files?.set('src/a.ts', 'a');
  files?.set('src/b.ts', 'b');
  const store = new MemoryStore();
  const made = apply(syntheticDocument({ topics: 1 }), [], {
    actor: 'user:me' as ActorRef,
    at: AT,
  });
  if (!made.ok) throw new Error();
  const replica = loroFactory.fromDocument(randomPeer(), made.document);
  await new SharedContainer(store, {
    name: replica.peer,
    current: () => ({ document: made.document, crdtState: replica.exportSnapshot() }),
    absorb: () => undefined,
  }).save();
  let tick = Date.parse(AT);
  const agent = await AgentWorkspace.open(
    store,
    { actor: 'agent:t' as ActorRef, session: 's', level, mayWriteDirectly: () => true },
    // Later each time it is asked, as a clock is: proposals are taken in order.
    () => new Date(tick++).toISOString() as Instant,
    files ?? undefined,
  );
  const call = (name: string, args: Record<string, unknown> = {}) =>
    callTool(agent, name, args);
  const add = (topics: unknown[], key: string = crypto.randomUUID()) =>
    call('add_topics', { baseRev: agent.rev, key, parent: made.document.root, topics });
  const update = (args: object, key: string = crypto.randomUUID()) =>
    call('update_topic', { baseRev: agent.rev, key, ...args });
  const idOf = (text: string) =>
    agent.draft.topics.find((t) => t.text[0]?.t === text)!.id as TopicId;
  return { agent, store, files: files!, call, add, update, idOf };
}

describe('recording sources', () => {
  it("records what each file holds now, by the server's reading and clock", async () => {
    const { agent, store, add, idOf } = await start();
    const result = await add([
      {
        text: 'A',
        sources: ['.\\src\\a.ts', 'src/a.ts'],
        children: [{ text: 'B', sources: ['src/b.ts'] }],
      },
    ]);
    expect(result.isError, result.text).toBe(false);
    const of = (name: string) =>
      agent.document.topics.find((t) => t.id === idOf(name))?.sources;
    const checkedAt = expect.stringMatching(
      /^2026-12-22T10:00:00\.\d{3}Z$/,
    ) as unknown as Instant;
    expect(of('A')).toEqual([{ path: 'src/a.ts', sha256: hash('a'), checkedAt }]);
    expect(of('B')).toEqual([{ path: 'src/b.ts', sha256: hash('b'), checkedAt }]);
    // And out of the merge state again, as another program opening the map has it.
    const other = await AgentWorkspace.open(store, {
      actor: 'agent:o' as ActorRef,
      session: 'o',
      level: 'read',
    });
    expect(other.document.topics.find((t) => t.id === idOf('A'))?.sources).toEqual(
      of('A'),
    );
  });

  it('takes paths only: never a hash or a time from the agent', async () => {
    const { add } = await start();
    const result = await add([
      { text: 'A', sources: [{ path: 'src/a.ts', sha256: hash('f'), checkedAt: AT }] },
    ]);
    expect(result.isError).toBe(true);
  });

  it('writes nothing at all when one file is missing, refused, or named by a way out', async () => {
    const { agent, files, add } = await start();
    files.now.set('.env', { kind: 'unreadable', why: 'files like it hold secrets' });
    const why = {
      'src/gone.ts': /there is no file/,
      '.env': /files like it hold secrets/,
      '../x.ts': /not a plain path/,
      'C:/x.ts': /not a path/,
    };
    for (const [path, reason] of Object.entries(why)) {
      const result = await add([
        { text: 'Fine', sources: ['src/a.ts'] },
        { text: 'Not', sources: [path] },
      ]);
      expect(result.isError, path).toBe(true);
      expect(result.text, path).toMatch(reason);
    }
    expect(files.reads).not.toContain('../x.ts');
    expect(agent.document.topics).toHaveLength(1);
  });

  it('replays a write from its key, even once the file is gone', async () => {
    const { agent, files, call } = await start();
    const args = {
      baseRev: agent.rev,
      key: 'k',
      parent: agent.document.root,
      topics: [{ text: 'A', sources: ['src/a.ts'] }],
    };
    expect((await call('add_topics', args)).isError).toBe(false);
    files.now.delete('src/a.ts');
    const again = await call('add_topics', args);
    expect(again.isError, again.text).toBe(false);
    expect(agent.document.topics).toHaveLength(2);
  });

  it('says so where the map is in no project', async () => {
    const { agent, call, add } = await start('write', null);
    for (const result of [
      await call('check_sources'),
      await add([{ text: 'A', sources: ['src/a.ts'] }]),
    ]) {
      expect(result.isError).toBe(true);
      expect(result.text).toMatch(/not in a project folder/);
    }
    expect(agent.document.topics).toHaveLength(1);
    expect((await add([{ text: 'A' }])).isError).toBe(false);
  });
});

describe('check_sources', () => {
  it('lists only topics whose files changed or went, until each is checked again', async () => {
    const { files, call, add, update, idOf } = await start();
    await add([
      { text: 'A', sources: ['src/a.ts'] },
      { text: 'B', sources: ['src/b.ts'] },
      { text: 'Both', sources: ['src/a.ts', 'src/b.ts'] },
      { text: 'None' },
    ]);
    expect((await call('check_sources')).text).toMatch(
      /to check: 0\nunchanged: 3\nwithout sources: 2/,
    );

    files.set('src/a.ts', 'c');
    const changed = (await call('check_sources')).text;
    expect(changed).toMatch(/to check: 2\nunchanged: 1/);
    expect(changed.match(/changed: src\/a\.ts/g)).toHaveLength(2);
    expect(changed).not.toContain('changed: src/b.ts');

    // Checked, and still right: sources alone.
    expect((await update({ id: idOf('A'), sources: ['src/a.ts'] })).isError).toBe(false);
    expect((await call('check_sources')).text).toMatch(/to check: 1\n/);
    files.now.delete('src/a.ts');
    expect((await call('check_sources')).text).toMatch(/missing: src\/a\.ts/);
    // Its file gone for good: another list, or none.
    await update({ id: idOf('A'), sources: null });
    await update({ id: idOf('Both'), sources: ['src/b.ts'] });
    expect((await call('check_sources')).text).toMatch(/to check: 0\n/);
  });

  it('an edit that says nothing of sources does not count as a check', async () => {
    const { files, call, add, update, idOf } = await start();
    await add([{ text: 'A', sources: ['src/a.ts'] }]);
    files.set('src/a.ts', 'c');
    await update({ id: idOf('A'), note: 'reworded' });
    expect((await call('check_sources')).text).toMatch(/to check: 1\n/);
  });

  it('reads each file once, keeps to a branch, and says when it lists fewer than there are', async () => {
    const { files, call, add, idOf } = await start();
    await add([
      { text: 'A', children: [{ text: 'A1', sources: ['src/a.ts'] }] },
      { text: 'B', sources: ['src/a.ts'] },
    ]);
    files.set('src/a.ts', 'c');
    files.reads.length = 0;
    expect((await call('check_sources', { limit: 1 })).text).toMatch(
      /to check: 2, shown: 1/,
    );
    expect(files.reads).toEqual(['src/a.ts']);
    const under = (await call('check_sources', { under: idOf('A') })).text;
    expect(under).toMatch(/to check: 1\n/);
    expect(under).toContain('"A1"');
  });

  it('suggesting: a check waiting for the person is not asked for twice', async () => {
    const { agent, files, call, add, update, idOf } = await start('suggest');
    expect((await add([{ text: 'A', sources: ['src/a.ts'] }])).isError).toBe(false);
    files.set('src/a.ts', 'c');
    expect((await call('check_sources')).text).toMatch(/to check: 1\n/);
    expect((await update({ id: idOf('A'), sources: ['src/a.ts'] })).isError).toBe(false);
    expect((await call('check_sources')).text).toMatch(/to check: 0\n/);
    expect(agent.document.topics).toHaveLength(1);
    expect((await call('search', { query: 'a.ts' })).text).toMatch(
      /proposed by you, waiting/,
    );
  });
});
