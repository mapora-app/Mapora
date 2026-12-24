/**
 * An agent started to suggest (ADR-0026): its writes are held as proposals,
 * a person settles them part by part in the map, and the agent learns how
 * each went - through the map's folder, as with the app.
 */
import { describe, expect, it } from 'vitest';
import {
  apply,
  diffToEffects,
  pendingParts,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type Operation,
  type ProposalId,
} from '@mapora/core';
import { loroFactory, randomPeer, type CrdtDocument } from '@mapora/crdt';
import { MemoryStore, SharedContainer, type FileStore } from '@mapora/persist';
import { callTool, toolsFor } from './tools.ts';
import { AgentWorkspace, type AgentIdentity } from './workspace.ts';

const AT = '2026-11-03T10:00:00.000Z' as Instant;
const HUMAN = 'user:local' as ActorRef;
const SUGGESTER: AgentIdentity = {
  actor: 'agent:claude' as ActorRef,
  session: 's1',
  level: 'suggest',
};

/** The open app, as far as the folder can tell. */
class Human {
  readonly replica: CrdtDocument;
  doc: MaporaDocument;
  readonly shared: SharedContainer;
  private constructor(store: FileStore, replica: CrdtDocument) {
    this.replica = replica;
    this.doc = replica.project();
    this.shared = new SharedContainer(store, {
      name: replica.peer,
      current: () => ({ document: this.doc, crdtState: replica.exportSnapshot() }),
      absorb: (state) => {
        replica.importBytes(state);
        this.doc = replica.project();
      },
    });
  }
  static async start(store: FileStore): Promise<Human> {
    const human = new Human(
      store,
      loroFactory.fromDocument(randomPeer(), syntheticDocument({ topics: 1 })),
    );
    await human.shared.save();
    return human;
  }
  async edit(operations: Operation[]): Promise<void> {
    await this.shared.refresh();
    const result = apply(this.doc, operations, { actor: HUMAN, at: AT, session: 'app' });
    if (!result.ok) throw new Error(result.error.message);
    this.replica.applyEffects(diffToEffects(this.doc, result.document));
    this.doc = result.document;
    await this.shared.save();
  }
  byText(text: string) {
    return this.doc.topics.find((t) => t.text[0]?.t === text);
  }
  /** Each waiting part, by the name of what it adds or the kind of change. */
  async waiting(): Promise<string[]> {
    await this.shared.refresh();
    return pendingParts(this.doc).map((p) =>
      p.change.kind === 'add' ? p.change.topic.text : p.change.kind,
    );
  }
  settle(
    proposal: string,
    parts: number[],
    outcome: 'accepted' | 'rejected',
  ): Promise<void> {
    return this.edit([{ op: 'settle', id: proposal as ProposalId, parts, outcome }]);
  }
}

const revOf = (text: string) => /rev: (\S+)/.exec(text)![1]!;
const proposalOf = (text: string) => /proposed: (p_\S+)/.exec(text)![1]!;
const createdOf = (text: string) =>
  /created, once accepted: ([^ ,]+(?:, [^ ,]+)*)/.exec(text)![1]!.split(', ');

describe('an agent that suggests', () => {
  it('proposes a map, the person accepts some and rejects the rest, and the agent sees which', async () => {
    const store = new MemoryStore();
    const human = await Human.start(store);
    const agent = await AgentWorkspace.open(store, SUGGESTER, () => AT);
    const root = agent.document.root;
    const rev0 = revOf((await callTool(agent, 'get_outline', {})).text);

    // 1. From a transcript: two branches, one part each. The map does not change.
    const built = await callTool(agent, 'add_topics', {
      baseRev: rev0,
      key: 'k1',
      parent: root,
      topics: [
        { text: 'Kitchen', children: [{ text: 'Order tiles', due: '2026-11-20' }] },
        { text: 'Garden', type: 'idea' },
      ],
    });
    expect(built.isError).toBe(false);
    expect(built.text).toMatch(/proposed: p_\S+ - 2 parts, waiting/);
    const first = proposalOf(built.text);
    const [kitchen] = createdOf(built.text);
    expect(agent.document.topics).toHaveLength(1);
    expect(await human.waiting()).toEqual(['Kitchen', 'Garden']);

    // 2. It builds on its own waiting topic: under Kitchen, which is only proposed.
    const rev1 = revOf(built.text);
    const more = await callTool(agent, 'add_topics', {
      baseRev: rev1,
      key: 'k2',
      parent: kitchen,
      topics: [{ text: 'Electrician' }],
    });
    expect(more.text).not.toMatch(/refused|no topic/);
    expect(more.isError).toBe(false);
    const second = proposalOf(more.text);
    expect((await callTool(agent, 'get_topic', { id: kitchen })).text).toMatch(
      /status: proposed by you/,
    );
    expect((await callTool(agent, 'get_outline', {})).text).toMatch(
      /your proposals: 3 parts waiting/,
    );

    // 3. Meanwhile the person renames the central topic; then settles.
    await human.edit([{ op: 'patchTopic', id: root, patch: { text: [{ t: 'Flat' }] } }]);
    await human.settle(first, [0], 'accepted');
    await human.settle(first, [1], 'rejected');
    await human.settle(second, [0], 'accepted');
    expect(human.byText('Kitchen')?.parent).toBe(root);
    expect(human.byText('Electrician')?.parent).toBe(human.byText('Kitchen')?.id);
    expect(human.byText('Garden')).toBeUndefined();
    expect(human.byText('Order tiles')?.provenance).toMatchObject({
      createdBy: 'agent:claude',
      changedBy: HUMAN,
    });
    expect(human.byText('Flat')).toBeDefined();

    // 4. The agent learns exactly how each went.
    const diff = await callTool(agent, 'diff_since', { rev: rev1 });
    expect(diff.text).toContain(`your proposal ${first} part 1: accepted by user:local`);
    expect(diff.text).toContain(`your proposal ${first} part 2: rejected by user:local`);
    expect(diff.text).toContain(`your proposal ${second} part 1: accepted by user:local`);
    expect(diff.text).toMatch(/renamed .* to "Flat"/);
    const listed = await callTool(agent, 'get_proposals', {});
    expect(listed.text).toMatch(/proposals: 2, parts waiting: 0/);
    expect(listed.text).toMatch(/2\. rejected by user:local: add "Garden"/);
  });

  it('is refused as stale when a topic it changes was changed since, like a write', async () => {
    const store = new MemoryStore();
    const human = await Human.start(store);
    const agent = await AgentWorkspace.open(store, SUGGESTER, () => AT);
    const rev0 = revOf((await callTool(agent, 'get_outline', {})).text);
    await human.edit([
      { op: 'patchTopic', id: human.doc.root, patch: { text: [{ t: 'Mine' }] } },
    ]);
    const late = await callTool(agent, 'update_topic', {
      baseRev: rev0,
      key: 'k',
      id: human.doc.root,
      text: 'Theirs',
    });
    expect(late.isError).toBe(true);
    expect(late.text).toMatch(/refused: stale/);
    expect(await human.waiting()).toEqual([]);
  });

  it('withdraws what is still waiting in one step, and leaves what the person accepted', async () => {
    const store = new MemoryStore();
    const human = await Human.start(store);
    const agent = await AgentWorkspace.open(store, SUGGESTER, () => AT);
    const rev0 = revOf((await callTool(agent, 'get_outline', {})).text);
    const built = await callTool(agent, 'add_topics', {
      baseRev: rev0,
      key: 'k1',
      parent: agent.document.root,
      topics: [{ text: 'Keep' }, { text: 'Drop' }, { text: 'Also drop' }],
    });
    await human.settle(proposalOf(built.text), [0], 'accepted');
    const undone = await callTool(agent, 'undo_my_session', { key: 'u1' });
    expect(undone.text).toMatch(/withdrawn: 2 waiting parts/);
    expect(await human.waiting()).toEqual([]);
    expect(human.byText('Keep')).toBeDefined();
    expect((await callTool(agent, 'undo_my_session', { key: 'u2' })).text).toMatch(
      /nothing-to-undo/,
    );
  });

  it("withdraws its own session's parts only - not what the same agent proposed in an earlier run", async () => {
    const store = new MemoryStore();
    const human = await Human.start(store);
    const earlier = await AgentWorkspace.open(store, SUGGESTER, () => AT);
    const root = earlier.document.root;
    await callTool(earlier, 'add_topics', {
      baseRev: revOf((await callTool(earlier, 'get_outline', {})).text),
      key: 'k1',
      parent: root,
      topics: [{ text: 'From yesterday' }],
    });
    const now = await AgentWorkspace.open(
      store,
      { ...SUGGESTER, session: 's2' },
      () => AT,
    );
    await callTool(now, 'add_topics', {
      baseRev: revOf((await callTool(now, 'get_outline', {})).text),
      key: 'k2',
      parent: root,
      topics: [{ text: 'From today' }],
    });
    expect((await callTool(now, 'undo_my_session', { key: 'u' })).text).toMatch(
      /withdrawn: 1 waiting part$/m,
    );
    expect(await human.waiting()).toEqual(['From yesterday']);
  });

  it('has no way to settle a proposal, its own or any other', async () => {
    const store = new MemoryStore();
    await Human.start(store);
    const agent = await AgentWorkspace.open(store, SUGGESTER, () => AT);
    const names = toolsFor(agent).map((t) => t.name);
    expect(names).toContain('get_proposals');
    expect(names.some((n) => /accept|reject|settle|approve/.test(n))).toBe(false);
    expect(toolsFor(agent).find((t) => t.name === 'add_topics')?.description).toMatch(
      /held as a proposal/,
    );
    const reader = await AgentWorkspace.open(
      store,
      { ...SUGGESTER, level: 'read' },
      () => AT,
    );
    expect(toolsFor(reader).map((t) => t.name)).not.toContain('get_proposals');
    expect(toolsFor(reader).some((t) => t.writes)).toBe(false);
  });
});
