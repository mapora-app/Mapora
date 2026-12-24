import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { ActorRef, Instant, TopicId } from '@mapora/schema';
import { apply } from './operations.ts';
import { isContainerName, linkKind, relativeMapLink, resolveMapLink } from './links.ts';
import { parseDocument, serialiseDocument } from './serialise.ts';
import { syntheticDocument } from './synthetic.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-11-02T10:00:00.000Z' as Instant };
const BACKSLASH = String.fromCharCode(92);

describe('what a link may be', () => {
  it('is a map by a relative path, or a web or mail address', () => {
    expect(linkKind('Health.mapora')).toBe('map');
    expect(linkKind('Work/Plan.mapora')).toBe('map');
    expect(linkKind('../Old/Notes.MMAP')).toBe('map');
    expect(linkKind('https://example.com/a?b=c')).toBe('web');
    expect(linkKind('mailto:me@example.com')).toBe('mail');
  });

  it('is nothing that could name anything else on the machine, or run anything', () => {
    for (const href of [
      'file:///C:/Maps/Plan.mapora',
      'C:/Maps/Plan.mapora',
      '/Maps/Plan.mapora',
      `Maps${BACKSLASH}Plan.mapora`,
      'javascript:alert(1)',
      'Plan.exe',
      'Plan.mapora/',
      'Plan.mapora/meta.json',
      '..',
      '',
      'https://',
      'Pl"an.mmap',
    ]) {
      expect(linkKind(href), href).toBeUndefined();
    }
  });

  it('tells a Mapora folder from a MindManager file', () => {
    expect(isContainerName('Plan.mapora')).toBe(true);
    expect(isContainerName('Plan.mmap')).toBe(false);
  });
});

describe('following a map link', () => {
  it('starts from the folder the linking map is in', () => {
    expect(resolveMapLink(['Maps'], 'Health.mapora')).toEqual(['Maps', 'Health.mapora']);
    expect(resolveMapLink(['Maps', 'Work'], '../Home/Plan.mmap')).toEqual([
      'Maps',
      'Home',
      'Plan.mmap',
    ]);
    expect(resolveMapLink([], './A/B.mapora')).toEqual(['A', 'B.mapora']);
  });

  it('never climbs above the root it was counted from', () => {
    expect(resolveMapLink([], '../Other.mapora')).toBeUndefined();
    expect(resolveMapLink(['Maps'], '../../Other.mapora')).toBeUndefined();
    expect(resolveMapLink(['Maps'], 'https://example.com')).toBeUndefined();
  });

  it('is the way back to where a relative link was made from', () => {
    expect(relativeMapLink(['Maps'], ['Maps', 'Health.mapora'])).toBe('Health.mapora');
    expect(relativeMapLink(['Maps', 'Work'], ['Maps', 'Home', 'Plan.mmap'])).toBe(
      '../Home/Plan.mmap',
    );
    expect(relativeMapLink([], ['A', 'B.mapora'])).toBe('A/B.mapora');
    // A folder named like the target's own name is not "shared" with it.
    expect(relativeMapLink(['X.mapora'], ['X.mapora'])).toBe('../X.mapora');
  });

  it('resolves every relative link it makes back to the map it was made for', () => {
    const name = fc.constantFrom('Maps', 'Work', 'Home', 'Old', 'A');
    fc.assert(
      fc.property(
        fc.array(name, { maxLength: 4 }),
        fc.array(name, { maxLength: 4 }),
        fc.constantFrom('Plan.mapora', 'Notes.mmap'),
        (from, folders, map) => {
          const to = [...folders, map];
          const href = relativeMapLink(from, to);
          expect(linkKind(href)).toBe('map');
          expect(resolveMapLink(from, href)).toEqual(to);
        },
      ),
    );
  });
});

describe('a topic with a link', () => {
  const doc = syntheticDocument({ topics: 2 });
  const leaf = doc.topics.find((t) => t.parent !== null)!.id;
  const linked = (href: string) =>
    apply(doc, [{ op: 'patchTopic', id: leaf, patch: { link: { href } } }], CTX);

  it('stamps the document 0.4.0, and round-trips byte for byte', () => {
    const result = linked('Health.mapora');
    if (!result.ok) throw new Error(result.error.message);
    expect(result.document.formatVersion).toBe('0.4.0');
    const text = serialiseDocument(result.document);
    expect(text).toContain('"link":{"href":"Health.mapora"}');
    expect(serialiseDocument(parseDocument(text))).toBe(text);
    // Taken off, it is gone; the inverse puts it back.
    const off = apply(
      result.document,
      [{ op: 'patchTopic', id: leaf, patch: { link: undefined } }],
      CTX,
    );
    if (!off.ok) throw new Error(off.error.message);
    expect(off.document.topics.find((t) => t.id === leaf)?.link).toBeUndefined();
    const back = apply(off.document, off.inverse, CTX);
    if (!back.ok) throw new Error(back.error.message);
    expect(back.document.topics.find((t) => t.id === leaf)?.link).toEqual({
      href: 'Health.mapora',
    });
  });

  it('is refused when the link could lead anywhere but a map or the web', () => {
    for (const href of ['file:///C:/x.mmap', 'javascript:alert(1)', 'C:/x.mapora']) {
      const result = linked(href);
      expect(result.ok, href).toBe(false);
    }
    const created = apply(
      doc,
      [
        {
          op: 'createTopic',
          id: 't-new' as TopicId,
          parent: doc.root,
          index: 0,
          patch: { link: { href: '../Plan.mmap' } },
        },
      ],
      CTX,
    );
    expect(created.ok && created.document.formatVersion).toBe('0.4.0');
  });
});
