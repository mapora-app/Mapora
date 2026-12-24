import { describe, expect, it } from 'vitest';
import {
  apply,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type ProposalId,
  type TopicId,
} from '@mapora/core';
import {
  inlineJson,
  inlineScript,
  interactiveHtml,
  picturesOf,
  shareable,
} from './interactive-html.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-11-03T10:00:00.000Z' as Instant };
const id = (s: string) => s as TopicId;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const TOPIC_PICTURE = 'a'.repeat(64);
const NOTE_PICTURE = 'b'.repeat(64);
const NOT_A_PICTURE = 'c'.repeat(64);
const HOSTILE = '</script><script>alert(1)</script><!--';

function map(): MaporaDocument {
  const base = syntheticDocument({ topics: 1 });
  const result = apply(
    base,
    [
      { op: 'patchTopic', id: base.root, patch: { text: [{ t: HOSTILE }] } },
      {
        op: 'createTopic',
        id: id('kitchen'),
        parent: base.root,
        index: 0,
        patch: {
          text: [{ t: 'Kitchen' }],
          image: { sha256: TOPIC_PICTURE, type: 'image/png', width: 10, height: 10 },
          note: [
            {
              t: `See ![tiles](asset:${NOTE_PICTURE}) and ![fake](asset:${NOT_A_PICTURE})`,
            },
          ],
          link: { href: '../Private/plans.mmap' },
        },
      },
      {
        op: 'createTopic',
        id: id('shop'),
        parent: base.root,
        index: 1,
        patch: { text: [{ t: 'Shop' }], link: { href: 'https://shop.example/tiles' } },
      },
    ],
    CTX,
  );
  if (!result.ok) throw new Error(result.error.message);
  return result.document;
}

const pictures = new Map([
  [TOPIC_PICTURE, PNG],
  [NOTE_PICTURE, PNG],
  // Named as a picture in a note, but not one: it stays out.
  [NOT_A_PICTURE, new TextEncoder().encode('<svg onload="alert(1)">')],
]);

const page = () =>
  interactiveHtml(map(), {
    title: HOSTILE,
    script: 'console.log("</script>")',
    pictures,
  });

describe('a map as an interactive web page', () => {
  it('lets exactly its own script run, and fetch nothing', async () => {
    const html = await page();
    const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(
      html,
    )![1]!;
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
    const style = /<style>([\s\S]*?)<\/style>/.exec(html)![1]!;
    const hash = async (s: string) => {
      const digest = new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)),
      );
      return btoa(String.fromCharCode(...digest));
    };
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain(`script-src 'sha256-${await hash(script)}'`);
    expect(policy).toContain(`style-src 'sha256-${await hash(style)}'`);
    expect(policy).toContain('img-src data:');
    expect(policy).not.toMatch(/unsafe|connect-src|https?:/);
    // One script that runs, and one block of data.
    expect(html.match(/<script/g)).toHaveLength(2);
  });

  it('carries the map as data no name in it can break out of', async () => {
    const html = await page();
    expect(html).toContain(
      '<title>&lt;/script&gt;&lt;script&gt;alert(1)&lt;/script&gt;&lt;!--</title>',
    );
    const data =
      /<script type="application\/json" id="mapora-map">([\s\S]*?)<\/script>/.exec(
        html,
      )![1]!;
    expect(data).not.toContain('<');
    const carried = JSON.parse(data) as {
      title: string;
      document: MaporaDocument;
      pictures: Record<string, string>;
    };
    expect(carried.title).toBe(HOSTILE);
    expect(
      carried.document.topics.find((t) => t.id === carried.document.root)?.text[0]?.t,
    ).toBe(HOSTILE);
  });

  it('carries the pictures that really are pictures, and only those', async () => {
    const carried = JSON.parse(
      /id="mapora-map">([\s\S]*?)<\/script>/.exec(await page())![1]!,
    ) as { pictures: Record<string, string> };
    expect(picturesOf(map()).sort()).toEqual([
      TOPIC_PICTURE,
      NOTE_PICTURE,
      NOT_A_PICTURE,
    ]);
    expect(Object.keys(carried.pictures).sort()).toEqual([TOPIC_PICTURE, NOTE_PICTURE]);
    expect(carried.pictures[TOPIC_PICTURE]).toBe(
      `data:image/png;base64,${btoa(String.fromCharCode(...PNG))}`,
    );
  });

  it("leaves out what the page does not need: who wrote what, and the person's own files", () => {
    const doc = shareable(map());
    expect(doc.topics.some((t) => t.provenance !== undefined)).toBe(false);
    expect(map().topics.some((t) => t.provenance !== undefined)).toBe(true);
    expect(doc.topics.find((t) => t.id === id('kitchen'))?.link).toBeUndefined();
    expect(doc.topics.find((t) => t.id === id('shop'))?.link?.href).toBe(
      'https://shop.example/tiles',
    );
    // Nor which files of the person's project a topic was written from.
    const sourced = apply(
      map(),
      [
        {
          op: 'patchTopic',
          id: map().root,
          patch: {
            sources: [
              { path: 'src/private-name.ts', sha256: 'a'.repeat(64), checkedAt: CTX.at },
            ],
          },
        },
      ],
      CTX,
    );
    if (!sourced.ok) throw new Error(sourced.error.message);
    expect(JSON.stringify(shareable(sourced.document))).not.toContain('private-name');
    // Nor an agent's proposal nobody accepted.
    const proposed = apply(
      map(),
      [
        {
          op: 'propose',
          id: `p_${'1'.repeat(26)}` as ProposalId,
          changes: [{ kind: 'update', id: map().root, text: 'Renamed' }],
        },
      ],
      { actor: 'agent:claude' as ActorRef, at: CTX.at },
    );
    if (!proposed.ok) throw new Error(proposed.error.message);
    expect(proposed.document.proposals).toBeDefined();
    expect(shareable(proposed.document).proposals).toBeUndefined();
  });

  it('carries no record of what agents changed, nor what they deleted', () => {
    const doc = syntheticDocument({ topics: 4 });
    const gone = doc.topics.find((t) => t.id !== doc.root)!;
    const wrote = apply(
      doc,
      [
        {
          op: 'write',
          id: `p_${'1'.repeat(26)}` as never,
          changes: [{ kind: 'delete', id: gone.id }],
        },
      ],
      { actor: 'agent:claude' as ActorRef, at: CTX.at },
    );
    if (!wrote.ok) throw new Error(wrote.error.message);
    expect(JSON.stringify(wrote.document)).toContain(gone.id);
    expect(JSON.stringify(shareable(wrote.document))).not.toContain(gone.id);
  });

  it('keeps a script from ending its own element, and means the same', () => {
    const code =
      '[`<!--${1}</script>`, "</SCRIPT >", /<!--(?:-?>|[\\s\\S]*?(?:-->|$))<\\/script/u.test("<!-- x --></script")]';
    const inline = inlineScript(code);
    expect(inline).not.toMatch(/<!--|<\/script/i);
    const run = (source: string): unknown => new Function(`return ${source}`)();
    expect(run(inline)).toEqual(run(code));
    expect(run(code)).toEqual(['<!--1</script>', '</SCRIPT >', true]);
    expect(inlineJson({ a: '</script>' })).toBe('{"a":"\\u003c/script>"}');
  });
});
