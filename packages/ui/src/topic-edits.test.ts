import { describe, expect, it } from 'vitest';
import {
  apply,
  emptyHistory,
  record,
  syntheticDocument,
  undoLast,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type MarkerId,
  type FieldId,
  type Operation,
  type PlainDate,
  type RelationId,
  type TagId,
  type Topic,
  type TopicId,
} from '@mapora/core';
import { STOCK_MARKERS } from '@mapora/render';
import {
  addField,
  addTag,
  addTick,
  fieldSuggestions,
  freshTagId,
  markerPalette,
  noteHasFormatting,
  noteMarkdown,
  relabel,
  removeField,
  relationsOf,
  relink,
  removeTag,
  removeTick,
  setCount,
  setDayMinutes,
  setLink,
  logMinutes,
  startTimer,
  stopTimer,
  setNote,
  setTaskField,
  tagSuggestions,
  toggleDay,
  toggleMarker,
  unlink,
} from './topic-edits.ts';
import { markdownTree } from './markdown.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-10-22T10:00:00.000Z' as Instant };
const BASE = syntheticDocument({ topics: 3 });
const ID = BASE.topics.find((t) => t.parent !== null)!.id;

/** A small stand-in for MapView: apply each batch, keeping history, as `run` does. */
class Map {
  doc: MaporaDocument;
  history = emptyHistory;
  constructor(doc: MaporaDocument) {
    this.doc = doc;
  }
  get topic(): Topic {
    return this.doc.topics.find((t) => t.id === ID)!;
  }
  run(operations: Operation[]): void {
    const result = apply(this.doc, operations, CTX);
    if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
    this.history = record(this.history, operations, result.inverse, CTX);
    this.doc = result.document;
  }
  undo(): void {
    const result = undoLast(this.doc, this.history, CTX.actor, CTX);
    if (!result.ok) throw new Error(result.error.message);
    this.doc = result.document;
    this.history = result.history;
  }
}

describe('priority and progress', () => {
  it('sets and clears a field, leaving the other, and makes a plain topic a task', () => {
    const map = new Map(BASE);
    expect(map.topic.type).toBe('topic');
    map.run(setTaskField(map.topic, 'priority', 2));
    map.run(setTaskField(map.topic, 'progress', 40));
    expect(map.topic.task).toEqual({ priority: 2, progress: 40 });
    expect(map.topic.type).toBe('task');
    map.run(setTaskField(map.topic, 'priority', undefined));
    expect(map.topic.task).toEqual({ progress: 40 });
    map.run(setTaskField(map.topic, 'progress', undefined));
    // No task left at all - not an empty one written to the file.
    expect(map.topic.task).toBeUndefined();
    expect('task' in map.topic).toBe(false);
  });

  it('leaves a topic of another type its type', () => {
    const risk = new Map({
      ...BASE,
      topics: BASE.topics.map((t) => (t.id === ID ? { ...t, type: 'risk' as const } : t)),
    });
    risk.run(setTaskField(risk.topic, 'priority', 1));
    expect(risk.topic.type).toBe('risk');
  });

  it('is no change at all when the value is already that', () => {
    const map = new Map(BASE);
    map.run(setTaskField(map.topic, 'progress', 50));
    expect(setTaskField(map.topic, 'progress', 50)).toEqual([]);
    expect(setTaskField(BASE.topics[1]!, 'priority', undefined)).toEqual([]);
  });
});

describe('tags', () => {
  it('defines a new tag and puts it on, in one step that one undo takes back', () => {
    const map = new Map(BASE);
    map.run(addTag(map.doc, map.topic, '  Urgent '));
    expect(map.doc.tags).toEqual({ urgent: { label: 'Urgent' } });
    expect(map.topic.tags).toEqual(['urgent']);
    map.undo();
    expect(map.doc.tags).toBeUndefined();
    expect(map.topic.tags).toBeUndefined();
  });

  it('reuses a tag the map has, whatever its case, and defines nothing', () => {
    const map = new Map({ ...BASE, tags: { 'w-1': { label: 'Waiting' } } });
    const ops = addTag(map.doc, map.topic, 'waiting');
    expect(ops.map((op) => op.op)).toEqual(['patchTopic']);
    map.run(ops);
    expect(map.topic.tags).toEqual(['w-1']);
    // Already on: nothing to do.
    expect(addTag(map.doc, map.topic, 'WAITING')).toEqual([]);
    expect(addTag(map.doc, map.topic, '   ')).toEqual([]);
  });

  it('takes a tag off, removing the field with the last one, and keeps the definition', () => {
    const map = new Map(BASE);
    map.run(addTag(map.doc, map.topic, 'One'));
    map.run(addTag(map.doc, map.topic, 'Two'));
    map.run(removeTag(map.topic, 'one' as TagId));
    expect(map.topic.tags).toEqual(['two']);
    map.run(removeTag(map.topic, 'two' as TagId));
    expect('tags' in map.topic).toBe(false);
    expect(Object.keys(map.doc.tags ?? {})).toEqual(['one', 'two']);
    expect(tagSuggestions(map.doc, map.topic)).toEqual(['One', 'Two']);
  });

  // Ids must match the format's pattern - plain ASCII - or the map fails the
  // published schema. The label keeps its own text.
  it('mints ids the format accepts, from labels in any script, never one taken', () => {
    const doc = {
      ...BASE,
      tags: { 'na-cekanju': { label: 'x' }, review: { label: 'y' }, tag: { label: 'z' } },
    };
    expect(freshTagId(doc, 'Na čekanju!')).toBe('na-cekanju-2');
    expect(freshTagId(doc, 'Đurđevdan')).toBe('durdevdan');
    expect(freshTagId(doc, 'Review')).toBe('review-2');
    expect(freshTagId(doc, 'Преглед')).toBe('tag-2');
    expect(freshTagId(BASE, '!!!')).toBe('tag');
    for (const id of [
      freshTagId(doc, 'x'.repeat(200)),
      freshTagId(doc, 'Ünïcödé ✓ ünd mehr'),
    ]) {
      expect(id).toMatch(/^[a-z0-9][a-z0-9-]{0,63}$/);
    }
  });
});

describe('markers', () => {
  const RED = STOCK_MARKERS.find((m) => m.id === 'flagred')!;

  it('defines a stock marker on first use, and one undo takes both back', () => {
    const map = new Map(BASE);
    const red = markerPalette(map.doc).find((m) => m.id === RED.id)!;
    expect(red.defined).toBe(false);
    map.run(toggleMarker(map.topic, red));
    expect(map.doc.legend?.markers?.['flagred']).toEqual(RED.entry);
    expect(map.topic.markers).toEqual(['flagred']);
    map.undo();
    expect(map.doc.legend).toBeUndefined();
    expect(map.topic.markers).toBeUndefined();
  });

  it('reuses the flag an imported map already has, under its own id', () => {
    // As the .mmap importer wrote one, but under some other id.
    const legend = {
      markers: { 'mm-1': { label: 'FlagRed', icon: 'urn:mindjet:FlagRed' } },
    };
    const map = new Map({ ...BASE, legend });
    const palette = markerPalette(map.doc);
    const red = palette.find((m) => m.shape === RED.shape)!;
    expect(red).toMatchObject({ id: 'mm-1', defined: true });
    // Offered once, as the stock red flag - not again under "This map".
    expect(palette.filter((m) => m.id === ('mm-1' as MarkerId))).toHaveLength(1);
    map.run(toggleMarker(map.topic, red));
    expect(map.topic.markers).toEqual(['mm-1']);
    expect(Object.keys(map.doc.legend?.markers ?? {})).toEqual(['mm-1']);
  });

  it('offers a map’s own markers too, and toggles a marker off again', () => {
    const legend = {
      markers: { atrisk: { label: 'TaskAtRisk', icon: 'urn:mindjet:TaskAtRisk' } },
    };
    const map = new Map({ ...BASE, legend });
    const own = markerPalette(map.doc).find((m) => m.group === 'This map')!;
    expect(own).toMatchObject({ id: 'atrisk', shape: undefined, defined: true });
    map.run(toggleMarker(map.topic, own));
    expect(map.topic.markers).toEqual(['atrisk']);
    map.run(toggleMarker(map.topic, own));
    expect('markers' in map.topic).toBe(false);
  });
});

describe('notes', () => {
  it('writes, rewrites and removes a note', () => {
    const map = new Map(BASE);
    map.run(setNote(map.topic, 'Call Ana\nabout the budget'));
    expect(map.topic.note).toEqual([{ t: 'Call Ana\nabout the budget' }]);
    expect(setNote(map.topic, 'Call Ana\nabout the budget')).toEqual([]);
    map.run(setNote(map.topic, ' \n '));
    expect('note' in map.topic).toBe(false);
    expect(setNote(map.topic, '')).toEqual([]);
  });

  // An imported note's formatting comes through editing as Markdown marks.
  it('reads a formatted note as Markdown that keeps every format', () => {
    const topic = {
      ...BASE.topics[1]!,
      note: [
        { t: 'Call ' },
        { t: 'Ana ', b: true as const },
        { t: 'soon', i: true as const },
        { t: ', see ' },
        { t: 'the docs', href: 'https://example.com/a b' },
        { t: ' or run ' },
        { t: 'make', code: true as const },
        { t: ' ' },
        { t: 'old', s: true as const },
      ],
    };
    expect(noteMarkdown(topic)).toBe(
      'Call **Ana** *soon*, see [the docs](<https://example.com/a b>) or run `make` ~~old~~',
    );
    expect(noteHasFormatting(topic)).toBe(true);
    // And it reads back as those formats - the address with its space too.
    const tree = JSON.stringify(markdownTree(noteMarkdown(topic)));
    for (const tag of ['strong', 'em', 'a', 'code', 'del'])
      expect(tree).toContain(`"tag":"${tag}"`);
    expect(tree).toContain('"href":"https://example.com/a b"');
    // Left as it reads, it is no change; edited, it is stored as the source.
    expect(setNote(topic, noteMarkdown(topic))).toEqual([]);
    const edited = setNote(topic, noteMarkdown(topic) + '!');
    expect(JSON.stringify(edited)).toContain('"note":[{"t":"Call **Ana** *soon*');
    const plain = { ...BASE.topics[1]!, note: [{ t: 'a' }, { t: 'b' }] };
    expect(setNote(plain, 'ab')).toEqual([]);
  });
});

describe('relations', () => {
  const [root, a, b] = BASE.topics.map((t) => t.id) as [TopicId, TopicId, TopicId];
  const R1 = 'r_000000000000000000000000r1' as RelationId;
  const R2 = 'r_000000000000000000000000r2' as RelationId;
  const linked = (): Map => {
    const map = new Map(BASE);
    map.run([
      { op: 'addRelation', relation: { id: R1, from: a, to: b, label: 'blocks' } },
      { op: 'addRelation', relation: { id: R2, from: root, to: a, label: 'relates-to' } },
    ]);
    return map;
  };

  it('lists a topic’s relations, its own first, each with the topic at the other end', () => {
    const map = linked();
    const rows = relationsOf(map.doc, a);
    expect(rows.map((r) => [r.relation.id, r.direction, r.other.id])).toEqual([
      [R1, 'out', b],
      [R2, 'in', root],
    ]);
    expect(relationsOf(map.doc, b).map((r) => r.direction)).toEqual(['in']);
    expect(relationsOf(BASE, a)).toEqual([]);
  });

  it('moves either end to another topic - not onto its other end, nor where it is', () => {
    const map = linked();
    const blocks = () => map.doc.relations!.find((r) => r.id === R1)!;
    // a -> b: move the start to the root, then the end to a.
    map.run(relink(blocks(), 'from', root));
    expect([blocks().from, blocks().to]).toEqual([root, b]);
    map.run(relink(blocks(), 'to', a));
    expect([blocks().from, blocks().to]).toEqual([root, a]);
    expect(relink(blocks(), 'to', root)).toEqual([]); // onto its own other end
    expect(relink(blocks(), 'from', root)).toEqual([]); // already there
    map.undo();
    expect([blocks().from, blocks().to]).toEqual([root, b]);
  });

  it('renames, puts back "relates-to" for a blank name, and deletes', () => {
    const map = linked();
    const blocks = () => map.doc.relations!.find((r) => r.id === R1)!;
    expect(relabel(blocks(), ' blocks ')).toEqual([]); // the same, once trimmed
    map.run(relabel(blocks(), '  depends on '));
    expect(blocks().label).toBe('depends on');
    map.run(relabel(blocks(), '   '));
    expect(blocks().label).toBe('relates-to');
    map.run(unlink(blocks()));
    expect(map.doc.relations!.map((r) => r.id)).toEqual([R2]);
    map.undo();
    expect(blocks().label).toBe('relates-to');
  });
});

describe('counters and habits', () => {
  const PUSH = 'push-ups' as FieldId;

  it('defines a new counter and puts it on at zero, in one step one undo takes back', () => {
    const map = new Map(BASE);
    map.run(addField(map.doc, map.topic, ' Push-ups ', { kind: 'counter' }));
    expect(map.doc.fields).toEqual({ [PUSH]: { label: 'Push-ups', kind: 'counter' } });
    expect(map.topic.fields).toEqual({ [PUSH]: { count: 0 } });
    map.undo();
    expect(map.doc.fields).toBeUndefined();
    expect(map.topic.fields).toBeUndefined();
  });

  it('reuses a field the map has, by any capitalisation, with ITS kind', () => {
    const map = new Map(BASE);
    map.run(
      addField(map.doc, map.topic, 'Run', {
        kind: 'habit',
        goal: { times: 3, per: 'week' },
      }),
    );
    expect(map.doc.fields?.['run']).toEqual({
      label: 'Run',
      kind: 'habit',
      times: 3,
      per: 'week',
    });
    const other = map.doc.topics.find((t) => t.parent !== null && t.id !== ID)!;
    // Asked for as a counter: the map's "run" is a habit, so a habit it is.
    const ops = addField(map.doc, other, 'RUN', { kind: 'counter' });
    expect(ops.map((op) => op.op)).toEqual(['patchTopic']);
    expect(JSON.stringify(ops)).toContain('"done":[]');
    expect(addField(map.doc, map.topic, 'run', { kind: 'counter' })).toEqual([]);
    expect(addField(map.doc, map.topic, '  ', { kind: 'counter' })).toEqual([]);
  });

  it('counts whole numbers only, and is no change at the same count', () => {
    const map = new Map(BASE);
    map.run(addField(map.doc, map.topic, 'Push-ups', { kind: 'counter' }));
    map.run(setCount(map.topic, PUSH, 2.6));
    expect(map.topic.fields?.[PUSH]).toEqual({ count: 3 });
    map.run(setCount(map.topic, PUSH, -1));
    expect(map.topic.fields?.[PUSH]).toEqual({ count: -1 });
    expect(setCount(map.topic, PUSH, -1)).toEqual([]);
    expect(setCount(map.topic, PUSH, Number.NaN)).toEqual([]);
    expect(setCount(map.topic, 'nowhere' as FieldId, 5)).toEqual([]);
  });

  it('ticks and unticks days, keeping them ascending, each once', () => {
    const map = new Map(BASE);
    map.run(addField(map.doc, map.topic, 'Run', { kind: 'habit' }));
    const RUN = 'run' as FieldId;
    for (const day of ['2026-10-27', '2026-10-20', '2026-10-25']) {
      map.run(toggleDay(map.topic, RUN, day as PlainDate));
    }
    expect(map.topic.fields?.[RUN]).toEqual({
      done: ['2026-10-20', '2026-10-25', '2026-10-27'],
    });
    map.run(toggleDay(map.topic, RUN, '2026-10-25' as PlainDate));
    expect(map.topic.fields?.[RUN]).toEqual({ done: ['2026-10-20', '2026-10-27'] });
    // A counter has no days to tick.
    expect(toggleDay(map.topic, PUSH, '2026-10-27' as PlainDate)).toEqual([]);
  });

  it('adds and takes off ticks one at a time, for a habit done several times a day', () => {
    const map = new Map(BASE);
    map.run(
      addField(map.doc, map.topic, 'Water', {
        kind: 'habit',
        goal: { times: 8, per: 'day' },
      }),
    );
    const WATER = 'water' as FieldId;
    expect(map.doc.fields?.[WATER]).toEqual({ label: 'Water', kind: 'habit', times: 8 });
    const D = '2026-10-27' as PlainDate;
    const E = '2026-10-26' as PlainDate;
    map.run(addTick(map.topic, WATER, D));
    map.run(addTick(map.topic, WATER, E));
    map.run(addTick(map.topic, WATER, D));
    expect(map.topic.fields?.[WATER]).toEqual({ done: [E, D, D] });
    map.run(removeTick(map.topic, WATER, D));
    expect(map.topic.fields?.[WATER]).toEqual({ done: [E, D] });
    map.run(removeTick(map.topic, WATER, D));
    expect(map.topic.fields?.[WATER]).toEqual({ done: [E] });
    expect(removeTick(map.topic, WATER, D)).toEqual([]);
    // Unticking a day takes every tick it has.
    map.run(addTick(map.topic, WATER, E));
    map.run(toggleDay(map.topic, WATER, E));
    expect(map.topic.fields?.[WATER]).toEqual({ done: [] });
    expect(addTick(map.topic, PUSH, D)).toEqual([]);
  });

  it('takes a field off, removing the field with the last, keeping the definition', () => {
    const map = new Map(BASE);
    map.run(addField(map.doc, map.topic, 'Push-ups', { kind: 'counter' }));
    map.run(removeField(map.topic, PUSH));
    expect('fields' in map.topic).toBe(false);
    expect(Object.keys(map.doc.fields ?? {})).toEqual([PUSH]);
    expect(fieldSuggestions(map.doc, map.topic)).toEqual(['Push-ups']);
    expect(removeField(map.topic, PUSH)).toEqual([]);
  });
});

describe('time', () => {
  const SPANISH = 'spanish' as FieldId;
  const SUN = '2026-11-08' as PlainDate;
  const SAT = '2026-11-07' as PlainDate;
  const timed = (): Map => {
    const map = new Map(BASE);
    map.run(
      addField(map.doc, map.topic, 'Spanish', {
        kind: 'time',
        goal: { minutes: 300, per: 'week' },
      }),
    );
    return map;
  };
  const value = (map: Map) => map.topic.fields?.[SPANISH];

  it('defines a time field with its goal in its shortest form, and puts it on with nothing logged', () => {
    const map = timed();
    expect(map.doc.fields?.[SPANISH]).toEqual({
      label: 'Spanish',
      kind: 'time',
      minutes: 300,
    });
    expect(value(map)).toEqual({ logged: {} });
    expect(map.doc.formatVersion).toBe('0.8.0');
    const daily = new Map(BASE);
    daily.run(
      addField(daily.doc, daily.topic, 'Read', {
        kind: 'time',
        goal: { minutes: 30, per: 'day' },
      }),
    );
    expect(daily.doc.fields?.['read']).toEqual({
      label: 'Read',
      kind: 'time',
      minutes: 30,
      per: 'day',
    });
    const none = new Map(BASE);
    none.run(addField(none.doc, none.topic, 'Work', { kind: 'time' }));
    expect(none.doc.fields?.['work']).toEqual({ label: 'Work', kind: 'time' });
  });

  it('logs minutes to a day, corrects a day, and takes a day out at 0', () => {
    const map = timed();
    map.run(logMinutes(map.topic, SPANISH, SUN, 30));
    map.run(logMinutes(map.topic, SPANISH, SUN, 15));
    map.run(logMinutes(map.topic, SPANISH, SAT, 60));
    expect(value(map)).toEqual({ logged: { [SAT]: 60, [SUN]: 45 } });
    map.run(setDayMinutes(map.topic, SPANISH, SAT, 50));
    expect(value(map)).toEqual({ logged: { [SAT]: 50, [SUN]: 45 } });
    map.run(setDayMinutes(map.topic, SPANISH, SAT, 0));
    expect(value(map)).toEqual({ logged: { [SUN]: 45 } });
    // Nothing to do is no step at all.
    expect(setDayMinutes(map.topic, SPANISH, SUN, 45)).toEqual([]);
    expect(logMinutes(map.topic, SPANISH, SUN, 0)).toEqual([]);
    expect(logMinutes(map.topic, SPANISH, SUN, Number.NaN)).toEqual([]);
    // Fewer than there are takes the day out, not below it.
    map.run(logMinutes(map.topic, SPANISH, SUN, -60));
    expect(value(map)).toEqual({ logged: {} });
  });

  it('starts and stops a timer, logging what it ran in the same step one undo takes back', () => {
    const map = timed();
    map.run(logMinutes(map.topic, SPANISH, SUN, 20));
    const at = '2026-11-08T09:00:00.000Z' as Instant;
    map.run(startTimer(map.topic, SPANISH, at));
    expect(value(map)).toEqual({ logged: { [SUN]: 20 }, running: at });
    // Already running: started again, it keeps its start.
    expect(startTimer(map.topic, SPANISH, '2026-11-08T10:00:00.000Z' as Instant)).toEqual(
      [],
    );
    // Logging by hand while it runs leaves it running.
    map.run(logMinutes(map.topic, SPANISH, SAT, 5));
    expect(value(map)).toEqual({ logged: { [SAT]: 5, [SUN]: 20 }, running: at });
    map.run(stopTimer(map.topic, SPANISH, SUN, 40));
    expect(value(map)).toEqual({ logged: { [SAT]: 5, [SUN]: 60 } });
    map.undo();
    expect(value(map)).toEqual({ logged: { [SAT]: 5, [SUN]: 20 }, running: at });
    // Discarded: stopped, nothing logged.
    map.run(stopTimer(map.topic, SPANISH, SUN, 0));
    expect(value(map)).toEqual({ logged: { [SAT]: 5, [SUN]: 20 } });
    expect(stopTimer(map.topic, SPANISH, SUN, 10)).toEqual([]);
  });

  it('leaves other kinds of field alone', () => {
    const map = timed();
    map.run(addField(map.doc, map.topic, 'Run', { kind: 'habit' }));
    const run = 'run' as FieldId;
    expect(logMinutes(map.topic, run, SUN, 30)).toEqual([]);
    expect(startTimer(map.topic, run, '2026-11-08T09:00:00.000Z' as Instant)).toEqual([]);
    expect(toggleDay(map.topic, SPANISH, SUN)).toEqual([]);
    expect(setCount(map.topic, SPANISH, 3)).toEqual([]);
  });
});

describe('where a topic leads', () => {
  const ops = (result: ReturnType<typeof setLink>) => {
    if ('problem' in result) throw new Error(result.problem);
    return result.operations;
  };

  it('is set to a map path or a web address, and taken off when blank', () => {
    const map = new Map(BASE);
    map.run(ops(setLink(map.topic, '  Health.mapora ')));
    expect(map.topic.link).toEqual({ href: 'Health.mapora' });
    expect(map.doc.formatVersion).toBe('0.4.0');
    expect(ops(setLink(map.topic, 'Health.mapora'))).toEqual([]);
    map.run(ops(setLink(map.topic, 'https://example.com')));
    expect(map.topic.link).toEqual({ href: 'https://example.com' });
    map.run(ops(setLink(map.topic, '')));
    expect(map.topic.link).toBeUndefined();
    expect(ops(setLink(map.topic, ''))).toEqual([]);
  });

  it("takes a path typed Windows' way, and refuses anything else", () => {
    const map = new Map(BASE);
    const typed = ['..', 'Work', 'Plan.mmap'].join(String.fromCharCode(92));
    map.run(ops(setLink(map.topic, typed)));
    expect(map.topic.link).toEqual({ href: '../Work/Plan.mmap' });
    for (const bad of [
      'C:/Maps/Plan.mapora',
      'file:///x.mmap',
      'notes.txt',
      'javascript:x',
    ]) {
      expect('problem' in setLink(map.topic, bad), bad).toBe(true);
    }
  });
});
