/**
 * What another writer's save changed, in a sentence - for the notice the app
 * shows when it takes one in (ADR-0021): a sync bringing GitHub or Linear up
 * to date, an agent writing, another window (ADR-0027).
 *
 * Who made each change is the topic's provenance: stamped from the writer's
 * identity, never from what it wrote. A removal has no topic left to say who,
 * so it is counted on its own. Proposals are not here - the suggestions pane
 * says when they arrive.
 *
 * Pure: tested in Node.
 */
import type { ActorRef, MaporaDocument, Topic } from '@mapora/core';

const ignoringProvenance = (topic: Topic): string => {
  const { provenance: _p, ...rest } = topic;
  return JSON.stringify(rest);
};

/** The syncs' writers by the names of what they bring in. */
const KNOWN: Readonly<Record<string, string>> = {
  'agent:github': 'GitHub',
  'agent:linear': 'Linear',
};

/** A writer as the person knows it: `agent:claude` is "claude"; the person's own name is another window. */
function writer(actor: ActorRef | undefined, me: ActorRef): string {
  if (actor === undefined) return 'someone';
  if (actor === me) return 'another window';
  const known = KNOWN[actor];
  if (known !== undefined) return known;
  const at = actor.indexOf(':');
  return at === -1 ? actor : actor.slice(at + 1);
}

/** One sentence on what changed between `before` and `after`, by whom - or undefined when no topic did. */
export function arrivals(
  before: MaporaDocument,
  after: MaporaDocument,
  me: ActorRef,
): string | undefined {
  const was = new Map(before.topics.map((t) => [t.id, t]));
  const now = new Set(after.topics.map((t) => t.id));
  const by = new Map<string, { added: number; changed: number }>();
  const count = (topic: Topic, kind: 'added' | 'changed') => {
    const name = writer(topic.provenance?.changedBy, me);
    const tally = by.get(name) ?? { added: 0, changed: 0 };
    tally[kind]++;
    by.set(name, tally);
  };
  for (const topic of after.topics) {
    const old = was.get(topic.id);
    if (old === undefined) count(topic, 'added');
    else if (old !== topic && ignoringProvenance(old) !== ignoringProvenance(topic))
      count(topic, 'changed');
  }
  const removed = before.topics.filter((t) => !now.has(t.id)).length;
  if (by.size === 0 && removed === 0) return undefined;
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  const parts = [...by].map(([name, t]) => {
    const what = [
      ...(t.added > 0 ? [`added ${plural(t.added, 'topic')}`] : []),
      ...(t.changed > 0 ? [`changed ${plural(t.changed, 'topic')}`] : []),
    ];
    return `${name} ${what.join(' and ')}`;
  });
  if (removed > 0)
    parts.push(`${plural(removed, 'topic')} ${removed === 1 ? 'was' : 'were'} removed`);
  const sentence = parts.join('; ');
  // An agent's direct change is recorded; a sync's or another window's is not (ADR-0036).
  const recorded = Object.keys(after.written ?? {}).some(
    (id) => before.written?.[id] === undefined,
  );
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.${recorded ? ' Suggestions, or Alt+S, to review or undo it.' : ''}`;
}
