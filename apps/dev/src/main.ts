/**
 * The dev harness. NOT a product.
 *
 * It exists to look at synthetic documents at sizes a real map will not reach
 * for a while - 10,000 topics on demand - and to watch the duality invariant
 * while editing. The Tauri shell in `apps/desktop` is the real host.
 *
 * The interaction wiring that used to live here moved to `@mapora/ui` when
 * the shell became the second host, exactly as the note here predicted. What is
 * left is what a harness actually is: a document generator, a size switcher and
 * a status line.
 */
import {
  syntheticDocument,
  topicIdFromBytes,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type Relation,
  type RelationId,
  type TagId,
  type TaskFields,
  type Topic,
  type TopicId,
} from '@mapora/core';
import { loroFactory } from '@mapora/crdt';
import { LAYOUT_LABELS, MapView, isLayoutName, type MapViewStatus } from '@mapora/ui';

const ACTOR = 'user:ana' as ActorRef;

const canvas = document.querySelector<HTMLCanvasElement>('#canvas')!;
const statsEl = document.querySelector<HTMLDivElement>('#stats')!;
const hintEl = document.querySelector<HTMLDivElement>('#hint')!;
const sizeEl = document.querySelector<HTMLSelectElement>('#size')!;
const layoutEl = document.querySelector<HTMLSelectElement>('#layout')!;
const routingEl = document.querySelector<HTMLSelectElement>('#routing')!;

hintEl.innerHTML =
  '<kbd>Enter</kbd> add topic · <kbd>Tab</kbd> add child · <kbd>F2</kbd> or just type to rename · ' +
  '<kbd>arrows</kbd> move · <kbd>Space</kbd> fold · <kbd>Ctrl+C</kbd>/<kbd>X</kbd>/<kbd>V</kbd> copy · ' +
  '<kbd>Ctrl+Z</kbd>/<kbd>Y</kbd> undo/redo · <kbd>drag a topic</kbd> re-parent';

/**
 * `core` is pure, so ids are minted by the host and passed in.
 *
 * The counter is SCRAMBLED into the leading bytes rather than written there
 * raw. Two earlier versions got this wrong in the same way: with the counter in
 * the low four bytes every id shared a twenty-character prefix, and moving it
 * to the high four barely helped, because small integers are mostly leading
 * zeros. Either way the status line - which shows the first eight characters,
 * the way `deriveAliases` does - rendered every topic as `t_000000`, and two
 * different topics were indistinguishable on screen. That is not a cosmetic
 * problem: it hid a real selection bug for several rounds of testing, because
 * "selected t_000000" read as "still the root" when it was in fact a new topic.
 *
 * A real id is random throughout, so a stand-in whose ids differ only in the
 * tail is not standing in for one.
 */
let minted = 0;
function mintId(): TopicId {
  minted++;
  // Knuth's multiplicative hash: spreads a small counter across all 32 bits,
  // so consecutive ids differ from the first character.
  const mixed = Math.imul(minted, 2654435761) >>> 0;
  const bytes = new Uint8Array(16);
  bytes[0] = (mixed >>> 24) & 0xff;
  bytes[1] = (mixed >>> 16) & 0xff;
  bytes[2] = (mixed >>> 8) & 0xff;
  bytes[3] = mixed & 0xff;
  bytes[8] = 0xde;
  bytes[9] = 0xad;
  return topicIdFromBytes(bytes);
}

/** `r_` plus the same 26 Crockford characters a topic id uses. */
function mintRelationId(): RelationId {
  return `r_${mintId().slice(2)}` as RelationId;
}

function showStatus(status: MapViewStatus): void {
  if (status.rejected !== undefined) {
    statsEl.innerHTML = `<span id="bad">${status.rejected.code}: ${status.rejected.message}</span>`;
    return;
  }
  statsEl.innerHTML =
    `<span>topics <b>${status.topics}</b></span>` +
    `<span>drawn <b>${status.draw.nodesDrawn}</b> / culled <b>${status.draw.nodesCulled}</b></span>` +
    `<span>links <b>${status.draw.relationsDrawn}</b></span>` +
    `<span>detail <b>${status.draw.detail}</b></span>` +
    `<span>selected <b>${status.selected === undefined ? 'none' : status.selected.slice(0, 8)}</b></span>` +
    `<span>layout <b>${status.layoutMs.toFixed(1)}ms</b></span>` +
    `<span>repaint <b>${status.drawMs.toFixed(2)}ms</b></span>` +
    `<span id="${status.duality === 'broken' ? 'bad' : status.duality}">duality <b>${status.duality === 'broken' ? 'BROKEN' : status.duality === 'checking' ? 'checking…' : 'ok'}</b></span>`;
}

const TAG_IDS = ['now', 'next', 'blocked'] as const;

/**
 * Give the synthetic document something worth looking at.
 *
 * `syntheticDocument` produces bare topics, which is exactly right for a layout
 * benchmark and useless for checking that priority badges, progress bars, tag
 * chips and relation labels actually render. The slice decorated here is
 * deterministic, so the same topics carry the same decorations at every size
 * and a visual change is a real change rather than a reshuffle.
 *
 * Harness-only. Nothing in `core` knows about it.
 */
function withDemoData(base: MaporaDocument): MaporaDocument {
  const topics: Topic[] = base.topics.map((topic, i) => {
    if (topic.parent === null) return topic;

    const priority =
      i % 3 === 0 ? (((((i / 3) | 0) % 5) + 1) as 1 | 2 | 3 | 4 | 5) : undefined;
    const progress = i % 4 === 0 ? (i * 17) % 101 : undefined;
    const task: TaskFields | undefined =
      priority === undefined && progress === undefined
        ? undefined
        : {
            ...(priority !== undefined ? { priority } : {}),
            ...(progress !== undefined ? { progress } : {}),
          };

    return {
      ...topic,
      ...(task !== undefined ? { task } : {}),
      ...(i % 5 === 0 ? { tags: [TAG_IDS[i % TAG_IDS.length]! as TagId] } : {}),
    };
  });

  // Cross-tree links: the thing a tree cannot express, which is why relations
  // exist at all. Every one carries a label - the format requires it.
  const relations: Relation[] = [];
  const pairs: readonly (readonly [number, number, string])[] = [
    [2, 9, 'blocks'],
    [4, 15, 'informs'],
    [7, 21, 'relates-to'],
  ];
  for (const [from, to, label] of pairs) {
    const a = topics[from]?.id;
    const b = topics[to]?.id;
    if (a === undefined || b === undefined) continue;
    relations.push({ id: mintRelationId(), from: a, to: b, label });
  }

  return {
    ...base,
    topics,
    tags: {
      now: { label: 'now' },
      next: { label: 'next' },
      blocked: { label: 'blocked' },
    },
    ...(relations.length > 0 ? { relations } : {}),
  };
}

function documentOf(topics: number) {
  const doc = withDemoData(syntheticDocument({ topics, branching: 6 }));
  return { doc, crdt: loroFactory.fromDocument('1', doc) };
}

const first = documentOf(Number(sizeEl.value));
const view = new MapView({
  canvas,
  host: {
    actor: ACTOR,
    mintId,
    mintRelationId,
    now: () => new Date().toISOString() as Instant,
  },
  document: first.doc,
  crdt: first.crdt,
  onStatus: showStatus,
});

layoutEl.addEventListener('change', () => {
  if (isLayoutName(layoutEl.value)) view.setLayout(layoutEl.value);
  view.focus();
});

routingEl.addEventListener('change', () => {
  view.setRouting(routingEl.value === 'orthogonal' ? 'orthogonal' : 'straight');
  view.focus();
});

sizeEl.addEventListener('change', () => {
  const next = documentOf(Number(sizeEl.value));
  view.open(next.doc, next.crdt);
});

document.querySelector('#fit')!.addEventListener('click', () => view.fit());
document.querySelector('#undo')!.addEventListener('click', () => {
  view.undo();
  view.focus();
});

// Keys are bound to the canvas rather than to window, so the harness has to
// give it focus once for the keyboard to work without a click first.
view.focus();

// The option labels come from the registry, so adding a view cannot leave the
// harness showing a stale name.
for (const option of layoutEl.options) {
  if (isLayoutName(option.value)) option.textContent = LAYOUT_LABELS[option.value];
}
