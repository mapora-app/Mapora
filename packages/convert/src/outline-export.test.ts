import { describe, expect, it } from 'vitest';
import {
  apply,
  syntheticDocument,
  type ActorRef,
  type MaporaDocument,
  type Instant,
  type TopicId,
} from '@mapora/core';
import { toMarkdown, toOpml } from './outline-export.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-11-03T10:00:00.000Z' as Instant };
const id = (s: string) => s as TopicId;

/** Kitchen > (Tiles - a done task with a note, Electrician - a task), Budget * 2 [web] linked; Kitchen folded. */
function map(): MaporaDocument {
  const base = syntheticDocument({ topics: 1 });
  const result = apply(
    base,
    [
      {
        op: 'patchTopic',
        id: base.root,
        patch: { text: [{ t: 'Kuća - plan' }], note: [{ t: 'The whole house.' }] },
      },
      {
        op: 'createTopic',
        id: id('kitchen'),
        parent: base.root,
        index: 0,
        patch: { text: [{ t: 'Kitchen' }], collapsed: true },
      },
      {
        op: 'createTopic',
        id: id('tiles'),
        parent: id('kitchen'),
        index: 0,
        patch: {
          text: [{ t: 'Tiles' }],
          type: 'task',
          task: { progress: 100 },
          note: [{ t: 'Grey, 30x60.\nFrom the supplier.' }],
        },
      },
      {
        op: 'createTopic',
        id: id('electrician'),
        parent: id('kitchen'),
        index: 1,
        patch: { text: [{ t: 'Electrician' }], type: 'task', task: { progress: 20 } },
      },
      {
        op: 'createTopic',
        id: id('budget'),
        parent: base.root,
        index: 1,
        patch: {
          text: [{ t: 'Budget *2* <b>[web]</b> & more' }],
          link: { href: 'https://example.com/a?b=1&c=2' },
        },
      },
    ],
    CTX,
  );
  if (!result.ok) throw new Error(result.error.message);
  return result.document;
}

describe('a map as Markdown', () => {
  it('is a heading, a nested list - folded branches too - and notes under their topics', () => {
    expect(toMarkdown(map())).toBe(
      [
        '# Kuća - plan',
        '',
        'The whole house.',
        '',
        '- Kitchen',
        '  - [x] Tiles',
        '',
        '    Grey, 30x60.',
        '    From the supplier.',
        '',
        '  - [ ] Electrician',
        '- [Budget \\*2\\* \\<b\\>\\[web\\]\\</b\\> & more](<https://example.com/a?b=1&c=2>)',
        '',
      ].join('\n'),
    );
  });
});

describe('a map as OPML', () => {
  it("is one outline a topic, with its note, a task's state and a link - all escaped", () => {
    const opml = toOpml(map());
    expect(opml).toContain('<title>Kuća - plan</title>');
    expect(opml).toContain('<outline text="Kuća - plan" _note="The whole house.">');
    expect(opml).toContain(
      '<outline text="Tiles" _note="Grey, 30x60.&#10;From the supplier." _status="checked"/>',
    );
    expect(opml).toContain('<outline text="Electrician" _status="unchecked"/>');
    expect(opml).toContain(
      '<outline text="Budget *2* &lt;b&gt;[web]&lt;/b&gt; &amp; more" type="link" url="https://example.com/a?b=1&amp;c=2"/>',
    );
    // Well-formed: every outline that opens, closes.
    expect((opml.match(/<outline [^>]*[^/]>/g) ?? []).length).toBe(
      (opml.match(/<\/outline>/g) ?? []).length,
    );
  });

  it('carries no character XML cannot', () => {
    const doc = map();
    const bad = {
      ...doc,
      topics: doc.topics.map((t) =>
        t.id === 'kitchen' ? { ...t, text: [{ t: 'a\u0007b\u0000c' }] } : t,
      ),
    };
    expect(toOpml(bad)).toContain('text="abc"');
  });
});
