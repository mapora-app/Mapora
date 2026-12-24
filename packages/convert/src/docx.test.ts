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
import { inlineRuns, toDocx } from './docx.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-11-03T10:00:00.000Z' as Instant };
const id = (s: string) => s as TopicId;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const SHA = 'a'.repeat(64);

function plan(): MaporaDocument {
  const base = syntheticDocument({ topics: 1 });
  const result = apply(
    base,
    [
      {
        op: 'patchTopic',
        id: base.root,
        patch: { text: [{ t: 'Kuća <plan> & "more"' }] },
      },
      {
        op: 'createTopic',
        id: id('kitchen'),
        parent: base.root,
        index: 0,
        patch: {
          text: [{ t: 'Kitchen' }],
          image: { sha256: SHA, type: 'image/png', width: 240, height: 120 },
          note: [
            { t: 'Do it **soon**.\n- tiles\n- *paint*\n[quote](https://example.com)' },
          ],
        },
      },
      {
        op: 'createTopic',
        id: id('tiles'),
        parent: id('kitchen'),
        index: 0,
        patch: {
          text: [{ t: 'Tiles' }],
          type: 'task',
          task: {
            start: '2026-11-03' as PlainDate,
            due: '2026-11-06' as PlainDate,
            progress: 50,
          },
        },
      },
      {
        op: 'createTopic',
        id: id('electrician'),
        parent: id('kitchen'),
        index: 1,
        patch: {
          text: [{ t: 'Electrician' }],
          type: 'task',
          task: { blockedBy: [id('tiles')] },
        },
      },
    ],
    CTX,
  );
  if (!result.ok) throw new Error(result.error.message);
  return result.document;
}

const parts = () =>
  unzipSync(toDocx(plan(), new Map([[SHA, { bytes: PNG, type: 'image/png' }]])));

describe('a map as a Word document', () => {
  it('is a zip of well-formed WordprocessingML, its picture included', () => {
    const files = parts();
    expect(Object.keys(files).sort()).toEqual([
      '[Content_Types].xml',
      '_rels/.rels',
      'word/_rels/document.xml.rels',
      'word/document.xml',
      'word/media/image1.png',
      'word/numbering.xml',
      'word/styles.xml',
    ]);
    for (const [name, bytes] of Object.entries(files)) {
      if (name.endsWith('.png')) continue;
      expect(() => parseXml(strFromU8(bytes)), name).not.toThrow();
    }
    expect(files['word/media/image1.png']).toEqual(PNG);
    expect(strFromU8(files['word/_rels/document.xml.rels']!)).toContain(
      'Target="media/image1.png"',
    );
  });

  it('puts the map in order: a title, headings by depth, the task line, the note', () => {
    const doc = strFromU8(parts()['word/document.xml']!);
    const styled = [
      ...doc.matchAll(
        /<w:pStyle w:val="([^"]+)"\/>.*?<w:t xml:space="preserve">([^<]*)<\/w:t>/g,
      ),
    ].map((m) => `${m[1]}: ${m[2]}`);
    expect(styled.slice(0, 3)).toEqual([
      'Title: Kuća &lt;plan&gt; &amp; &quot;more&quot;',
      'Heading1: Kitchen',
      'Note: Do it ',
    ]);
    expect(styled).toContain('Heading2: Tiles');
    expect(styled).toContain('TaskInfo: Start 3 Nov 2026 · Due 6 Nov 2026 · 50% done');
    expect(styled).toContain('TaskInfo: Waits for Tiles');
    expect(doc).toContain('<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>');
    // 240 x 120 pixels, in English Metric Units.
    expect(doc).toContain('<wp:extent cx="2286000" cy="1143000"/>');
  });

  it("keeps a note's emphasis, and gives a link's address after its words", () => {
    expect(
      inlineRuns('Do it **soon**, *please*, with `code` - see [docs](https://x.example)'),
    ).toEqual([
      { text: 'Do it ' },
      { text: 'soon', bold: true },
      { text: ', ' },
      { text: 'please', italic: true },
      { text: ', with ' },
      { code: true, text: 'code' },
      { text: ' - see ' },
      { text: 'docs (https://x.example)' },
    ]);
    expect(inlineRuns(`![tiles.png](asset:${SHA})`)).toEqual([{ text: 'tiles.png' }]);
  });

  it('says where a picture Word cannot show would be, rather than breaking the file', () => {
    const files = unzipSync(
      toDocx(plan(), new Map([[SHA, { bytes: PNG, type: 'image/webp' }]])),
    );
    expect(Object.keys(files).some((n) => n.startsWith('word/media/'))).toBe(false);
    expect(strFromU8(files['word/document.xml']!)).toContain(
      'a WebP picture, which Word cannot show',
    );
  });
});
