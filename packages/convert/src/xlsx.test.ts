import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { parseXml } from '@rgrove/parse-xml';
import {
  apply,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type PlainDate,
  type TopicId,
} from '@mapora/core';
import { columnName, toXlsx } from './xlsx.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-11-03T10:00:00.000Z' as Instant };
const id = (s: string) => s as TopicId;
const day = (s: string) => s as PlainDate;

/** Kuća > Kitchen (folded) > Tiles (3-6 Nov, half done), Electrician (6-12 Nov, waits for Tiles); Move in (milestone 20 Nov). */
function plan(): MaporaDocument {
  const base = syntheticDocument({ topics: 1 });
  const result = apply(
    base,
    [
      { op: 'patchTopic', id: base.root, patch: { text: [{ t: 'Kuća' }] } },
      {
        op: 'createTopic',
        id: id('kitchen'),
        parent: base.root,
        index: 0,
        patch: { text: [{ t: 'Kitchen' }], collapsed: true, note: [{ t: 'All of it.' }] },
      },
      {
        op: 'createTopic',
        id: id('tiles'),
        parent: id('kitchen'),
        index: 0,
        patch: {
          text: [{ t: 'Tiles' }],
          type: 'task',
          task: { start: day('2026-11-03'), due: day('2026-11-06'), progress: 50 },
        },
      },
      {
        op: 'createTopic',
        id: id('electrician'),
        parent: id('kitchen'),
        index: 1,
        patch: {
          text: [{ t: '=HYPERLINK("http://evil.example","Electrician")' }],
          type: 'task',
          task: {
            start: day('2026-11-06'),
            due: day('2026-11-12'),
            blockedBy: [id('tiles')],
          },
        },
      },
      {
        op: 'createTopic',
        id: id('movein'),
        parent: base.root,
        index: 1,
        patch: {
          text: [{ t: 'Move in' }],
          type: 'task',
          task: { due: day('2026-11-20') },
        },
      },
    ],
    CTX,
  );
  if (!result.ok) throw new Error(result.error.message);
  return result.document;
}

const files = () =>
  unzipSync(toXlsx(plan(), { today: day('2026-11-03'), open: 'gantt' }));
const text = (name: string) => strFromU8(files()[name]!);
/** The cell at `ref` in a sheet: its attributes and its value or text. */
function cell(
  sheet: string,
  ref: string,
): { s?: string; t?: string; v?: string; text?: string } | undefined {
  const match = new RegExp(`<c r="${ref}"([^>]*?)(?:/>|>(.*?)</c>)`).exec(sheet);
  if (match === null) return undefined;
  const attrs = Object.fromEntries(
    [...match[1]!.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]),
  );
  const inner = match[2] ?? '';
  return {
    ...attrs,
    v: /<v>(.*?)<\/v>/.exec(inner)?.[1],
    text: /<t[^>]*>(.*?)<\/t>/.exec(inner)?.[1],
  };
}

describe('a map as an Excel workbook', () => {
  it('is a zip of well-formed SpreadsheetML parts', () => {
    const parts = files();
    expect(Object.keys(parts).sort()).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'xl/_rels/workbook.xml.rels',
      'xl/styles.xml',
      'xl/workbook.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ]);
    for (const [name, bytes] of Object.entries(parts))
      expect(() => parseXml(strFromU8(bytes)), name).not.toThrow();
    expect(text('xl/workbook.xml')).toContain('activeTab="1"');
  });

  it('has an outline of every topic - a folded branch too - grouped so Excel folds it', () => {
    const sheet = text('xl/worksheets/sheet1.xml');
    expect(cell(sheet, 'B3')?.text).toBe('Kitchen');
    expect(cell(sheet, 'A3')?.text).toBe('1');
    expect(cell(sheet, 'A4')?.text).toBe('1.1');
    expect(cell(sheet, 'B4')?.text).toBe('Tiles');
    expect(sheet).toMatch(/<row r="4" outlineLevel="2">/);
    expect(cell(sheet, 'I3')?.text).toBe('All of it.');
    // A real date and a real percentage, not text.
    expect(cell(sheet, 'F4')).toMatchObject({ v: '46329', s: '2' });
    expect(cell(sheet, 'E4')).toMatchObject({ v: '0.5', s: '3' });
    expect(sheet).toContain('<autoFilter ref="A1:I6"/>');
  });

  it('has a Gantt sheet: dates, days, who waits for whom, and each task painted across its days', () => {
    const sheet = text('xl/worksheets/sheet2.xml');
    // Row 3 is the central topic, 4 Kitchen (a summary of what is under it), 5 Tiles.
    expect(cell(sheet, 'B5')?.text).toBe('Tiles');
    expect(cell(sheet, 'C5')?.v).toBe('46329');
    expect(cell(sheet, 'E5')?.v).toBe('4');
    expect(cell(sheet, 'G6')?.text).toBe('1.1');
    // The range opens three days before the first task: 31 Oct is column H.
    expect(columnName(8 + 3)).toBe('K');
    expect(cell(sheet, 'K5')?.s).toBe('5'); // 3 Nov: done
    expect(cell(sheet, 'L5')?.s).toBe('5'); // 4 Nov: done - half of four days
    expect(cell(sheet, 'M5')?.s).toBe('4'); // 5 Nov: still to do
    expect(cell(sheet, 'K4')?.s).toBe('7'); // Kitchen: a summary bar
    expect(cell(sheet, 'AB7')?.text).toBe('◆'); // 20 Nov: Move in, a milestone
    expect(sheet).toContain('state="frozen"');
    expect(sheet).toContain('tabSelected="1"');
  });

  it('keeps a name that looks like a formula a string', () => {
    const sheet = text('xl/worksheets/sheet2.xml');
    const name = cell(sheet, 'B6');
    expect(name?.t).toBe('inlineStr');
    expect(name?.text).toBe(
      '=HYPERLINK(&quot;http://evil.example&quot;,&quot;Electrician&quot;)',
    );
    expect(sheet).not.toContain('<f>');
  });

  it('names columns as Excel does', () => {
    expect([1, 26, 27, 52, 53, 702, 703].map(columnName)).toEqual([
      'A',
      'Z',
      'AA',
      'AZ',
      'BA',
      'ZZ',
      'AAA',
    ]);
  });
});
