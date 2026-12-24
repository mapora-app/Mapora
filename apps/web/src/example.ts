/**
 * The example map: a small, finished-looking plan, for someone who has just
 * opened Mapora and would otherwise look at one empty topic.
 *
 * Built when it is asked for rather than kept as a file, because its dates are
 * counted from today: a plan written down once would be all overdue a month
 * later, and Today and the week's filter would have nothing to show.
 *
 * Everyone and everything in it is made up. It uses what the app can do - tasks
 * and roll-ups, tags, markers, a habit, time, links, a saved view, and an
 * agent's suggestions waiting for an answer - so trying a feature needs no
 * setting up. Its first branch says which key does what.
 */
import {
  dayFromNumber,
  dayNumber,
  orderKeyAt,
  proposalIdFromBytes,
  type ActorRef,
  type FieldId,
  type FieldValue,
  type Instant,
  type MaporaDocument,
  type MarkerId,
  type PlainDate,
  type ProposalId,
  type TagId,
  type TaskFields,
  type Topic,
  type TopicId,
  type TopicType,
} from '@mapora/core';
import { blankMap, randomRelationId, randomTopicId } from '@mapora/ui';

export const EXAMPLE_NAME = 'Example map';

/** What the example's suggestions are signed with: no real agent made them. */
const AGENT = 'agent:example' as ActorRef;

/** The oldest format with everything used here - time fields are the newest of it. */
const VERSION = '0.8.0';

interface Branch {
  readonly text: string;
  /** To point at it, from a relation or a suggestion. */
  readonly key?: string;
  readonly type?: TopicType;
  /** Days from today: the start and the due date. */
  readonly start?: number;
  readonly due?: number;
  readonly progress?: number;
  readonly priority?: TaskFields['priority'];
  readonly tags?: readonly string[];
  readonly markers?: readonly string[];
  readonly fields?: Readonly<Record<string, FieldValue>>;
  readonly note?: string;
  readonly style?: Readonly<Record<string, unknown>>;
  readonly under?: readonly Branch[];
}

/** The plan, for a `day` that turns a number of days from today into a date. */
function plan(day: (offset: number) => PlainDate): Branch {
  return {
    text: 'Community garden',
    note: 'An example to try things on. Change anything: nothing is kept until you save it, and **New** starts a map of your own.',
    under: [
      {
        text: 'Build the garden',
        style: { fill: '#dbeafe', bold: true, branch: '#2563eb' },
        under: [
          {
            text: 'Clear the site',
            type: 'task',
            start: -12,
            due: -5,
            progress: 100,
            tags: ['outdoors'],
          },
          {
            text: 'Build raised beds',
            type: 'task',
            start: -4,
            due: 3,
            progress: 60,
            priority: 1,
            tags: ['outdoors', 'helpers'],
            note: '## Six beds, 2 m × 1 m\n\n- [x] Buy the boards\n- [x] Cut them to size\n- [ ] Screw the frames together\n- [ ] Fill with soil\n\nTwo people can finish a bed in **about an hour**.',
          },
          {
            text: 'Connect the water',
            key: 'water',
            type: 'task',
            start: 2,
            due: 6,
            progress: 0,
            priority: 1,
            markers: ['exclamation'],
            under: [{ text: 'A dry summer', type: 'risk' }],
          },
          {
            text: 'Lay the paths',
            type: 'task',
            start: 7,
            due: 12,
            progress: 0,
            tags: ['outdoors', 'helpers'],
          },
        ],
      },
      {
        text: 'Planting',
        style: { fill: '#dcfce7', bold: true, branch: '#16a34a' },
        under: [
          {
            text: 'Water the seedlings',
            fields: {
              // Every day up to yesterday: today's is left to tick.
              watered: { done: [-6, -5, -4, -3, -2, -1].map(day) },
            },
          },
          {
            text: 'First planting day',
            key: 'planting',
            type: 'task',
            due: 18,
            progress: 0,
            markers: ['star'],
            tags: ['helpers'],
          },
          {
            text: 'Order the seeds',
            key: 'order',
            type: 'task',
            due: 0,
            progress: 0,
            priority: 2,
          },
          {
            text: 'What to grow',
            under: [
              { text: 'Tomatoes', key: 'tomatoes', type: 'idea' },
              { text: 'Beans', type: 'idea' },
              { text: 'Herbs', type: 'idea' },
            ],
          },
        ],
      },
      {
        text: 'People',
        style: { fill: '#ede9fe', bold: true, branch: '#7c3aed' },
        under: [
          {
            text: 'Answer the school',
            type: 'task',
            due: -2,
            progress: 50,
            tags: ['paperwork'],
            note: 'They would like one bed for their gardening club.',
          },
          {
            text: 'Hours in the garden',
            fields: {
              hours: {
                logged: Object.fromEntries(
                  [
                    [-8, 120],
                    [-5, 90],
                    [-3, 60],
                    [-1, 75],
                  ].map(([offset, minutes]) => [day(offset!), minutes!]),
                ),
              },
            },
          },
          { text: 'Opening party', type: 'task', due: 30, progress: 0, priority: 3 },
        ],
      },
      {
        text: 'Money and decisions',
        style: { fill: '#ffedd5', bold: true, branch: '#ea580c' },
        under: [
          {
            text: 'Apply for the city grant',
            type: 'task',
            start: -3,
            due: 9,
            progress: 30,
            priority: 2,
            tags: ['paperwork'],
          },
          {
            text: 'Budget',
            note: '| What | Cost |\n| --- | --- |\n| Boards and screws | 240 |\n| Soil | 180 |\n| Water connection | 310 |\n| Seeds and tools | 95 |',
          },
          { text: 'No pesticides', type: 'decision', markers: ['check'] },
          { text: 'Who keeps the keys?', type: 'question' },
        ],
      },
      {
        text: 'Start here',
        style: { fill: '#fef3c7', bold: true, branch: '#ca8a04' },
        under: [
          { text: 'Enter adds a topic, Tab a subtopic, F2 renames' },
          { text: 'Alt+S: an agent has suggestions for you' },
          { text: 'Alt+T: what is due today' },
          { text: 'Ctrl+G: the plan as a timeline' },
          { text: 'F1: every key' },
        ],
      },
    ],
  };
}

function randomProposalId(): ProposalId {
  return proposalIdFromBytes(crypto.getRandomValues(new Uint8Array(16)));
}

/** The example, as if `actor` had made it, with its dates set around `today`. */
export function exampleMap(
  actor: ActorRef,
  now: Instant,
  today: PlainDate,
): MaporaDocument {
  const day = (offset: number): PlainDate => dayFromNumber(dayNumber(today) + offset);
  const blank = blankMap(actor, now);
  const provenance = {
    createdBy: actor,
    createdAt: now,
    changedBy: actor,
    changedAt: now,
  };

  const keyed = new Map<string, TopicId>();
  const at = (key: string): TopicId => keyed.get(key)!;
  const topics: Topic[] = [];
  const grow = (branch: Branch, id: TopicId, parent: TopicId | null, i: number): void => {
    if (branch.key !== undefined) keyed.set(branch.key, id);
    const task: TaskFields = {
      ...(branch.start !== undefined ? { start: day(branch.start) } : {}),
      ...(branch.due !== undefined ? { due: day(branch.due) } : {}),
      ...(branch.progress !== undefined ? { progress: branch.progress } : {}),
      ...(branch.priority !== undefined ? { priority: branch.priority } : {}),
    };
    topics.push({
      id,
      parent,
      order: orderKeyAt(i),
      text: [{ t: branch.text }],
      type: branch.type ?? 'topic',
      ...(Object.keys(task).length > 0 ? { task } : {}),
      ...(branch.tags !== undefined ? { tags: branch.tags as readonly TagId[] } : {}),
      ...(branch.markers !== undefined
        ? { markers: branch.markers as readonly MarkerId[] }
        : {}),
      ...(branch.fields !== undefined
        ? { fields: branch.fields as Readonly<Record<FieldId, FieldValue>> }
        : {}),
      ...(branch.note !== undefined ? { note: [{ t: branch.note }] } : {}),
      ...(branch.style !== undefined ? { style: branch.style } : {}),
      provenance,
    });
    branch.under?.forEach((child, n) => grow(child, randomTopicId(), id, n));
  };
  grow(plan(day), blank.root, null, 0);

  return {
    ...blank,
    formatVersion: VERSION,
    topics: topics.sort((a, b) => (a.id < b.id ? -1 : 1)),
    relations: [
      {
        id: randomRelationId(),
        from: at('tomatoes'),
        to: at('order'),
        label: 'on the list',
        provenance,
      },
    ],
    tags: {
      helpers: { label: 'Needs helpers' },
      outdoors: { label: 'Outdoors' },
      paperwork: { label: 'Paperwork' },
    },
    // The app's own markers, defined the way using one defines it.
    legend: {
      markers: {
        check: { label: 'Done' },
        exclamation: { label: 'Important' },
        star: { label: 'Star' },
      },
    },
    fields: {
      hours: { label: 'Worked', kind: 'time', minutes: 300, per: 'week' },
      watered: { label: 'Watered', kind: 'habit' },
    },
    proposals: {
      [randomProposalId()]: {
        by: AGENT,
        at: now,
        parts: [
          {
            change: {
              kind: 'add',
              parent: at('water'),
              topic: {
                id: randomTopicId(),
                text: 'Set up two rain barrels',
                type: 'task',
                note: 'They cover about a week without rain, if the connection is late.',
                task: { due: day(5) },
              },
            },
          },
          {
            change: {
              kind: 'update',
              id: at('planting'),
              note: 'Ask the volunteers a week before. Bring gloves, watering cans and labels.',
            },
          },
        ],
      },
    },
    views: {
      helpers: { name: 'Needs helpers', filter: { tags: ['helpers' as TagId] } },
      'this-week': { name: 'This week', filter: { due: 'week' } },
    },
  };
}
