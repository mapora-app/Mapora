/**
 * Counters and habits through the CRDT: byte-for-byte duality, counting that
 * adds up across devices, days ticked on two devices kept, and the schema.
 */
import { describe, expect, it } from 'vitest';
import {
  apply,
  diffToEffects,
  serialiseDocument,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type FieldId,
  type Instant,
  type Operation,
  type PlainDate,
  type TopicId,
} from '@mapora/core';
import { validateDocument } from '@mapora/schema/validate';
import { loroFactory } from './loro.ts';
import type { CrdtDocument } from './port.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-10-27T10:00:00.000Z' as Instant };
const PUSH = 'push-ups' as FieldId;
const RUN = 'run' as FieldId;
const BASE = syntheticDocument({ topics: 3 });
const LEAF = BASE.topics.find((t) => t.parent !== null)!.id;

interface State {
  doc: MaporaDocument;
  crdt: CrdtDocument;
}

/** Apply, and carry the change into the CRDT as MapView does. */
function step(state: State, ...operations: Operation[]): void {
  const result = apply(state.doc, operations, CTX);
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  state.crdt.applyEffects(diffToEffects(state.doc, result.document));
  state.doc = result.document;
}

const same = (state: State): void =>
  expect(serialiseDocument(state.crdt.project())).toBe(serialiseDocument(state.doc));

const fieldsOf = (doc: MaporaDocument, id: TopicId = LEAF) =>
  doc.topics.find((t) => t.id === id)?.fields;

function count(state: State, n: number): void {
  const fields = fieldsOf(state.doc) ?? {};
  step(state, {
    op: 'patchTopic',
    id: LEAF,
    patch: { fields: { ...fields, [PUSH]: { count: n } } },
  });
}

function days(state: State, done: string[]): void {
  const fields = fieldsOf(state.doc) ?? {};
  step(state, {
    op: 'patchTopic',
    id: LEAF,
    patch: { fields: { ...fields, [RUN]: { done: done as PlainDate[] } } },
  });
}

function tracked(): State {
  const state = { doc: BASE, crdt: loroFactory.fromDocument('1', BASE) };
  step(
    state,
    { op: 'defineField', id: PUSH, field: { label: 'Push-ups', kind: 'counter' } },
    { op: 'defineField', id: RUN, field: { label: 'Run', kind: 'habit' } },
  );
  return state;
}

describe('fields through the CRDT', () => {
  it('project exactly the document, through every kind of change', () => {
    const state = tracked();
    same(state); // definitions, and the version stamp
    expect(state.crdt.project().formatVersion).toBe('0.2.0');
    count(state, 0);
    same(state);
    count(state, 5);
    count(state, 3);
    same(state);
    days(state, ['2026-10-25', '2026-10-27']);
    same(state);
    days(state, ['2026-10-27']);
    same(state);
    // Off the topic, then back on: it starts again from nothing.
    step(state, { op: 'patchTopic', id: LEAF, patch: { fields: undefined } });
    same(state);
    count(state, 1);
    days(state, []);
    same(state);
    expect(fieldsOf(state.crdt.project())).toEqual({
      [PUSH]: { count: 1 },
      [RUN]: { done: [] },
    });
    // A whole map seeded with fields, as opening a saved one does.
    const reopened = loroFactory.fromDocument('2', state.doc);
    expect(serialiseDocument(reopened.project())).toBe(serialiseDocument(state.doc));
  });

  // The reason counts are not plain values: the later of two writes would win,
  // and one device's counting would be lost.
  it('adds up counting done on two devices at once', () => {
    const a = tracked();
    count(a, 3);
    const b = { doc: a.doc, crdt: loroFactory.join('2', a.crdt.exportSnapshot()) };
    count(a, 4); // +1 here
    count(b, 5); // +2 there
    a.crdt.importBytes(b.crdt.exportSince(undefined));
    b.crdt.importBytes(a.crdt.exportSince(undefined));
    expect(fieldsOf(a.crdt.project())?.[PUSH]).toEqual({ count: 6 });
    expect(serialiseDocument(a.crdt.project())).toBe(serialiseDocument(b.crdt.project()));
  });

  it('keeps every day ticked on either device, and an untick on one', () => {
    const a = tracked();
    days(a, ['2026-10-20', '2026-10-21']);
    const b = { doc: a.doc, crdt: loroFactory.join('2', a.crdt.exportSnapshot()) };
    days(a, ['2026-10-20', '2026-10-21', '2026-10-26']);
    days(b, ['2026-10-21', '2026-10-27']); // ticked the 27th, unticked the 20th
    a.crdt.importBytes(b.crdt.exportSince(undefined));
    b.crdt.importBytes(a.crdt.exportSince(undefined));
    expect(fieldsOf(a.crdt.project())?.[RUN]).toEqual({
      done: ['2026-10-21', '2026-10-26', '2026-10-27'],
    });
    expect(serialiseDocument(a.crdt.project())).toBe(serialiseDocument(b.crdt.project()));
  });

  // Deleting a topic leaves its counter as it was; restoring it must not add
  // the old count on top of itself.
  it('restores a deleted topic with its count, not twice its count', () => {
    const state = tracked();
    count(state, 7);
    const deleted = apply(state.doc, [{ op: 'deleteSubtree', id: LEAF }], CTX);
    if (!deleted.ok) throw new Error(deleted.error.message);
    state.crdt.applyEffects(diffToEffects(state.doc, deleted.document));
    const restored = apply(deleted.document, deleted.inverse, CTX);
    if (!restored.ok) throw new Error(restored.error.message);
    state.crdt.applyEffects(diffToEffects(deleted.document, restored.document));
    state.doc = restored.document;
    expect(fieldsOf(state.crdt.project())?.[PUSH]).toEqual({ count: 7 });
    same(state);
  });

  it('validate against the published schema - and a wrong value does not', () => {
    const state = tracked();
    count(state, 2);
    days(state, ['2026-10-27']);
    const json = JSON.parse(serialiseDocument(state.doc)) as Record<string, unknown>;
    expect(validateDocument(json).ok).toBe(true);
    const topics = (json['topics'] as Record<string, unknown>[]).map((t) =>
      t['id'] === LEAF ? { ...t, fields: { [PUSH]: { count: 1.5 } } } : t,
    );
    expect(validateDocument({ ...json, topics }).ok).toBe(false);
    const counterWithWeeks = {
      ...json,
      fields: { [PUSH]: { label: 'P', kind: 'counter', perWeek: 3 } },
    };
    expect(validateDocument(counterWithWeeks).ok).toBe(false);
  });

  it('validate goals and repeated days - and refuse a goal said two ways', () => {
    const state = tracked();
    step(state, {
      op: 'defineField',
      id: RUN,
      field: { label: 'Water', kind: 'habit', times: 8, per: 'day' },
    });
    days(state, ['2026-10-27', '2026-10-27', '2026-10-28']);
    const json = JSON.parse(serialiseDocument(state.doc)) as Record<string, unknown>;
    expect(validateDocument(json).ok).toBe(true);
    const withFields = (fields: Record<string, unknown>) =>
      validateDocument({ ...json, fields }).ok;
    expect(withFields({ [RUN]: { label: 'W', kind: 'habit', perWeek: 3 } })).toBe(true);
    expect(withFields({ [RUN]: { label: 'W', kind: 'habit', per: 'month' } })).toBe(true);
    expect(
      withFields({
        [RUN]: { label: 'W', kind: 'habit', perWeek: 3, times: 3, per: 'week' },
      }),
    ).toBe(false);
    expect(withFields({ [PUSH]: { label: 'P', kind: 'counter', times: 2 } })).toBe(false);
    expect(withFields({ [RUN]: { label: 'W', kind: 'habit', per: 'fortnight' } })).toBe(
      false,
    );
    expect(withFields({ [RUN]: { label: 'W', kind: 'habit', times: 0 } })).toBe(false);
  });
});

describe('a day ticked more than once, through the CRDT', () => {
  it('projects exactly the ticks, as they go up and down', () => {
    const state = tracked();
    days(state, ['2026-10-26', '2026-10-27', '2026-10-27', '2026-10-27']);
    expect(state.doc.formatVersion).toBe('0.3.0'); // a 0.2.0 reader takes each day once
    same(state);
    days(state, ['2026-10-26', '2026-10-26', '2026-10-27']);
    same(state);
    days(state, ['2026-10-27']);
    same(state);
    days(state, ['2026-10-27', '2026-10-27']);
    same(state);
    const reopened = loroFactory.fromDocument('2', state.doc);
    expect(serialiseDocument(reopened.project())).toBe(serialiseDocument(state.doc));
  });

  it('adds up a glass logged on each of two devices', () => {
    const a = tracked();
    days(a, ['2026-10-27', '2026-10-27']);
    const b = { doc: a.doc, crdt: loroFactory.join('2', a.crdt.exportSnapshot()) };
    days(a, ['2026-10-27', '2026-10-27', '2026-10-27']); // one more here
    days(b, ['2026-10-27', '2026-10-27', '2026-10-27', '2026-10-27']); // two more there
    a.crdt.importBytes(b.crdt.exportSince(undefined));
    b.crdt.importBytes(a.crdt.exportSince(undefined));
    expect(fieldsOf(a.crdt.project())?.[RUN]).toEqual({
      done: Array(5).fill('2026-10-27'),
    });
    expect(serialiseDocument(a.crdt.project())).toBe(serialiseDocument(b.crdt.project()));
  });

  it('lets clearing a day beat adding to it elsewhere, the same on both', () => {
    const a = tracked();
    days(a, ['2026-10-27', '2026-10-27']);
    const b = { doc: a.doc, crdt: loroFactory.join('2', a.crdt.exportSnapshot()) };
    days(a, []); // cleared here
    days(b, ['2026-10-27', '2026-10-27', '2026-10-27']); // one more there
    a.crdt.importBytes(b.crdt.exportSince(undefined));
    b.crdt.importBytes(a.crdt.exportSince(undefined));
    expect(fieldsOf(a.crdt.project())?.[RUN]).toEqual({ done: [] });
    expect(serialiseDocument(a.crdt.project())).toBe(serialiseDocument(b.crdt.project()));
    // Ticked again later, the day starts from one - nothing left over.
    a.doc = a.crdt.project();
    days(a, ['2026-10-27']);
    same(a);
    expect(fieldsOf(a.crdt.project())?.[RUN]).toEqual({ done: ['2026-10-27'] });
  });
});

const SPANISH = 'spanish' as FieldId;

function timed(): State {
  const state = { doc: BASE, crdt: loroFactory.fromDocument('1', BASE) };
  step(state, {
    op: 'defineField',
    id: SPANISH,
    field: { label: 'Spanish', kind: 'time', minutes: 300 },
  });
  return state;
}

function log(state: State, logged: Record<string, number>, running?: string): void {
  const fields = fieldsOf(state.doc) ?? {};
  step(state, {
    op: 'patchTopic',
    id: LEAF,
    patch: {
      fields: {
        ...fields,
        [SPANISH]: {
          logged,
          ...(running !== undefined ? { running: running as Instant } : {}),
        },
      },
    },
  });
}

function sync(a: State, b: State): void {
  a.crdt.importBytes(b.crdt.exportSince(undefined));
  b.crdt.importBytes(a.crdt.exportSince(undefined));
  expect(serialiseDocument(a.crdt.project())).toBe(serialiseDocument(b.crdt.project()));
}

describe('time, through the CRDT', () => {
  it('projects exactly the minutes and the timer, as they change', () => {
    const state = timed();
    expect(state.doc.formatVersion).toBe('0.8.0');
    same(state);
    log(state, { '2026-11-07': 30 });
    same(state);
    log(state, { '2026-11-07': 45, '2026-11-08': 20 }, '2026-11-08T09:00:00.000Z');
    same(state);
    log(state, { '2026-11-08': 20 }); // a day cleared, the timer stopped
    same(state);
    log(state, { '2026-11-07': 10, '2026-11-08': 20 }); // and the day back, at less
    same(state);
    const reopened = loroFactory.fromDocument('2', state.doc);
    expect(serialiseDocument(reopened.project())).toBe(serialiseDocument(state.doc));
  });

  it('adds up half an hour logged on each of two devices on the same day', () => {
    const a = timed();
    log(a, { '2026-11-08': 60 });
    const b = { doc: a.doc, crdt: loroFactory.join('2', a.crdt.exportSnapshot()) };
    log(a, { '2026-11-08': 90 });
    log(b, { '2026-11-07': 15, '2026-11-08': 90 });
    sync(a, b);
    expect(fieldsOf(a.crdt.project())?.[SPANISH]).toEqual({
      logged: { '2026-11-07': 15, '2026-11-08': 120 },
    });
  });

  it('lets clearing a day beat adding to it elsewhere, the same on both', () => {
    const a = timed();
    log(a, { '2026-11-08': 60 });
    const b = { doc: a.doc, crdt: loroFactory.join('2', a.crdt.exportSnapshot()) };
    log(a, {});
    log(b, { '2026-11-08': 75 });
    sync(a, b);
    expect(fieldsOf(a.crdt.project())?.[SPANISH]).toEqual({ logged: {} });
  });

  // Two corrections downwards at once can take off more than there was: the
  // day is then not shown, and logging it again lands exactly.
  it('hides a day two corrections took below nothing, and logs it again exactly', () => {
    const a = timed();
    log(a, { '2026-11-08': 60 });
    const b = { doc: a.doc, crdt: loroFactory.join('2', a.crdt.exportSnapshot()) };
    log(a, { '2026-11-08': 10 });
    log(b, { '2026-11-08': 20 });
    sync(a, b);
    expect(fieldsOf(a.crdt.project())?.[SPANISH]).toEqual({ logged: {} });
    a.doc = a.crdt.project();
    log(a, { '2026-11-08': 15 });
    same(a);
    expect(fieldsOf(a.crdt.project())?.[SPANISH]).toEqual({
      logged: { '2026-11-08': 15 },
    });
  });

  it('stops a timer stopped on the other device', () => {
    const a = timed();
    log(a, {}, '2026-11-08T09:00:00.000Z');
    const b = { doc: a.doc, crdt: loroFactory.join('2', a.crdt.exportSnapshot()) };
    expect(fieldsOf(b.crdt.project())?.[SPANISH]).toEqual({
      logged: {},
      running: '2026-11-08T09:00:00.000Z',
    });
    log(b, { '2026-11-08': 40 });
    sync(a, b);
    expect(fieldsOf(a.crdt.project())?.[SPANISH]).toEqual({
      logged: { '2026-11-08': 40 },
    });
  });

  it('validates against the published schema - and a wrong one does not', () => {
    const state = timed();
    log(state, { '2026-11-08': 45 }, '2026-11-08T09:00:00.000Z');
    const json = JSON.parse(serialiseDocument(state.doc)) as Record<string, unknown>;
    expect(validateDocument(json).ok).toBe(true);
    const withFields = (fields: Record<string, unknown>) =>
      validateDocument({ ...json, fields }).ok;
    expect(withFields({ [SPANISH]: { label: 'S', kind: 'time' } })).toBe(true);
    expect(
      withFields({ [SPANISH]: { label: 'S', kind: 'time', minutes: 30, per: 'day' } }),
    ).toBe(true);
    expect(withFields({ [SPANISH]: { label: 'S', kind: 'time', times: 3 } })).toBe(false);
    expect(withFields({ [SPANISH]: { label: 'S', kind: 'time', minutes: 0 } })).toBe(
      false,
    );
    expect(withFields({ [SPANISH]: { label: 'S', kind: 'habit', minutes: 30 } })).toBe(
      false,
    );
    expect(withFields({ [SPANISH]: { label: 'S', kind: 'counter', minutes: 30 } })).toBe(
      false,
    );
    const valued = (value: unknown) =>
      validateDocument({
        ...json,
        topics: (json['topics'] as Record<string, unknown>[]).map((t) =>
          t['id'] === LEAF ? { ...t, fields: { [SPANISH]: value } } : t,
        ),
      }).ok;
    expect(valued({ logged: {} })).toBe(true);
    expect(valued({ logged: { '2026-11-08': 0 } })).toBe(false);
    expect(valued({ logged: { Sunday: 30 } })).toBe(false);
    expect(valued({ logged: {}, running: 'soon' })).toBe(false);
  });
});

describe('a link, through the CRDT', () => {
  it('projects exactly, validates, and converges when set on two devices at once', () => {
    const a = { doc: BASE, crdt: loroFactory.fromDocument('1', BASE) };
    step(a, { op: 'patchTopic', id: LEAF, patch: { link: { href: 'Health.mapora' } } });
    same(a);
    expect(a.crdt.project().formatVersion).toBe('0.4.0');
    const json = JSON.parse(serialiseDocument(a.doc)) as Record<string, unknown>;
    expect(validateDocument(json).ok).toBe(true);
    const withLink = (href: string) =>
      validateDocument({
        ...json,
        topics: (json['topics'] as Record<string, unknown>[]).map((t) =>
          t['id'] === LEAF ? { ...t, link: { href } } : t,
        ),
      }).ok;
    expect(withLink('../Work/Plan.mmap')).toBe(true);
    expect(withLink('file:///C:/Plan.mmap')).toBe(false);
    expect(withLink('javascript:alert(1)')).toBe(false);

    const b = { doc: a.doc, crdt: loroFactory.join('2', a.crdt.exportSnapshot()) };
    step(a, { op: 'patchTopic', id: LEAF, patch: { link: { href: 'Work.mapora' } } });
    step(b, { op: 'patchTopic', id: LEAF, patch: { link: undefined } });
    a.crdt.importBytes(b.crdt.exportSince(undefined));
    b.crdt.importBytes(a.crdt.exportSince(undefined));
    expect(serialiseDocument(a.crdt.project())).toBe(serialiseDocument(b.crdt.project()));
  });
});
