import { describe, expect, it } from 'vitest';
import {
  syntheticDocument,
  type Attachment,
  type MaporaDocument,
  type Topic,
  type TopicImage,
} from '@mapora/core';
import { horizontalLayout } from '@mapora/layout';
import {
  attachmentBadgeOf,
  decoratedMeasure,
  imageRectOf,
  linkBadgeOf,
  textBoxOf,
} from './draw.ts';
import { mapToSvg, SvgContext } from './svg.ts';

const IMAGE: TopicImage = {
  sha256: 'a'.repeat(64),
  type: 'image/png',
  width: 200,
  height: 100,
};
const FILE: Attachment = {
  name: 'Plan.pdf',
  sha256: 'b'.repeat(64),
  type: 'application/pdf',
  size: 10,
};
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

const BASE = syntheticDocument({ topics: 3 });
const LEAF = BASE.topics.find((t) => t.parent !== null)!.id;

function withLeaf(patch: Partial<Topic>): MaporaDocument {
  return {
    ...BASE,
    topics: BASE.topics.map((t) => (t.id === LEAF ? { ...t, ...patch } : t)),
  };
}

function leafOf(doc: MaporaDocument) {
  const node = horizontalLayout(doc, decoratedMeasure()).nodes.get(LEAF)!;
  return { node, topic: doc.topics.find((t) => t.id === LEAF)! };
}

describe('a picture on a topic', () => {
  it('makes the box room for it above the label - wide enough, and taller by it', () => {
    const plain = decoratedMeasure()(BASE.topics.find((t) => t.id === LEAF)!);
    const pictured = decoratedMeasure()({
      ...BASE.topics.find((t) => t.id === LEAF)!,
      image: IMAGE,
    });
    expect(pictured.width).toBeGreaterThanOrEqual(IMAGE.width + 12);
    expect(pictured.height).toBe(plain.height + IMAGE.height + 6);
  });

  it('puts the label below it, where the editor will sit too', () => {
    const { node, topic } = leafOf(withLeaf({ image: IMAGE }));
    const picture = imageRectOf(node, topic)!;
    const label = textBoxOf(node, topic);
    expect(label.y).toBeGreaterThanOrEqual(picture.y + picture.height);
    expect(label.y + label.height).toBeLessThanOrEqual(node.y + node.height / 2);
    expect(picture.x + picture.width / 2).toBeCloseTo(node.x);
  });

  it('is drawn when handed over, a frame while it is read, and said to be missing when it is', () => {
    const doc = withLeaf({ image: IMAGE });
    const layout = horizontalLayout(doc, decoratedMeasure());
    const drawn = mapToSvg(layout, doc, { imageOf: () => ({ href: PNG }) }).svg;
    expect(drawn).toContain(`href="${PNG}"`);
    expect(drawn).toContain('width="200" height="100"');

    const reading = mapToSvg(layout, doc, { imageOf: () => undefined }).svg;
    expect(reading).not.toContain('<image');
    expect(reading).not.toContain('Picture missing');

    expect(mapToSvg(layout, doc, { imageOf: () => 'missing' }).svg).toContain(
      '>Picture missing</text>',
    );
  });
});

describe('a printout', () => {
  it('embeds pictures inline, and nothing that would fetch or run', () => {
    const context = new SvgContext();
    for (const href of [
      'https://example.com/x.png',
      'data:image/svg+xml;base64,PHN2Zz4=',
      'data:text/html;base64,PGI+',
      `${PNG}" onload="alert(1)`,
      'javascript:alert(1)',
    ]) {
      context.drawImage({ href }, 0, 0, 10, 10);
    }
    context.drawImage({ src: PNG }, 0, 0, 10, 10);
    expect(context.toSvg(10, 10)).not.toContain('<image');
    context.drawImage({ href: PNG }, 1, 2, 3, 4);
    expect(context.toSvg(10, 10)).toContain(`x="1" y="2" width="3" height="4"`);
  });
});

describe('the attachments mark', () => {
  it('takes a place in the row after the link marks, and the box is wide enough for it', () => {
    const { node, topic } = leafOf(
      withLeaf({ attachments: [FILE], link: { href: 'Health.mapora' } }),
    );
    const link = linkBadgeOf(node, topic)!;
    const clip = attachmentBadgeOf(node, topic)!;
    // After the ↗ and the map link's ▸.
    expect(clip.x).toBeCloseTo(link.x + 30);
    expect(clip.y).toBe(link.y);
    expect(clip.x + clip.width).toBeLessThanOrEqual(node.x + node.width / 2 - 5);
  });

  it('is first in the row with no link, and absent with no attachments', () => {
    const { node, topic } = leafOf(withLeaf({ attachments: [FILE] }));
    expect(attachmentBadgeOf(node, topic)!.x).toBeCloseTo(node.x - node.width / 2 + 7);
    const bare = leafOf(withLeaf({ attachments: [] }));
    expect(attachmentBadgeOf(bare.node, bare.topic)).toBeUndefined();
  });
});
