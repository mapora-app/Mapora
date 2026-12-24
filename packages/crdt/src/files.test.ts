import { describe, expect, it } from 'vitest';
import {
  apply,
  filesOf,
  findViolations,
  parseDocument,
  serialiseDocument,
  syntheticDocument,
  type ActorRef,
  type Attachment,
  type MaporaDocument,
  type Instant,
  type TopicImage,
} from '@mapora/core';
import { validateDocument } from '@mapora/schema/validate';
import { loroFactory } from './loro.ts';

const CTX = { actor: 'user:me' as ActorRef, at: '2026-11-02T10:00:00.000Z' as Instant };
const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const IMAGE: TopicImage = { sha256: A, type: 'image/png', width: 240, height: 160 };
const PLAN: Attachment = {
  name: 'Plan ćč.pdf',
  sha256: B,
  type: 'application/pdf',
  size: 48213,
};

const base = syntheticDocument({ topics: 3 });
const leaf = base.topics.find((t) => t.parent !== null)!.id;

function withFiles(image: TopicImage | undefined, attachments?: Attachment[]) {
  return apply(
    base,
    [{ op: 'patchTopic', id: leaf, patch: { image, attachments } }],
    CTX,
  );
}

function ok(result: ReturnType<typeof apply>): MaporaDocument {
  if (!result.ok) throw new Error(result.error.message);
  return result.document;
}

describe("a topic's picture and attachments", () => {
  it('stamp the document 0.5.0, and round-trip byte for byte in key order', () => {
    const doc = ok(withFiles(IMAGE, [PLAN]));
    expect(doc.formatVersion).toBe('0.5.0');
    const text = serialiseDocument(doc);
    expect(text).toContain(
      `"image":{"sha256":"${A}","type":"image/png","width":240,"height":160}`,
    );
    expect(text).toContain(
      `"attachments":[{"name":"Plan ćč.pdf","sha256":"${B}","type":"application/pdf","size":48213}]`,
    );
    expect(serialiseDocument(parseDocument(text))).toBe(text);
    expect(validateDocument(JSON.parse(text)).ok).toBe(true);
    expect(filesOf(doc)).toEqual(new Set([A, B]));
  });

  it('leave a document without them where it was', () => {
    expect(ok(withFiles(undefined, [])).formatVersion).toBe(base.formatVersion);
  });

  it('come off the topic, and back with undo', () => {
    const on = withFiles(IMAGE, [PLAN]);
    const off = apply(
      ok(on),
      [
        {
          op: 'patchTopic',
          id: leaf,
          patch: { image: undefined, attachments: undefined },
        },
      ],
      CTX,
    );
    const topic = ok(off).topics.find((t) => t.id === leaf)!;
    expect(topic.image).toBeUndefined();
    expect(topic.attachments).toBeUndefined();
    if (!off.ok) throw new Error();
    const back = ok(apply(off.document, off.inverse, CTX)).topics.find(
      (t) => t.id === leaf,
    )!;
    expect(back.image).toEqual(IMAGE);
    expect(back.attachments).toEqual([PLAN]);
  });

  it('are refused - by the invariant and the schema alike - when they are not files of the map', () => {
    const wrong: [TopicImage | undefined, Attachment[] | undefined][] = [
      [{ ...IMAGE, sha256: '../document.json' }, undefined],
      [{ ...IMAGE, sha256: A.toUpperCase() }, undefined],
      [{ ...IMAGE, type: 'image/svg+xml' as TopicImage['type'] }, undefined],
      [{ ...IMAGE, width: 0 }, undefined],
      [{ ...IMAGE, height: 5000 }, undefined],
      [undefined, [{ ...PLAN, name: '../evil.exe' }]],
      [undefined, [{ ...PLAN, name: 'C:\\evil.exe' }]],
      [undefined, [{ ...PLAN, name: '..' }]],
      [undefined, [{ ...PLAN, name: 'a\u0000b' }]],
      [undefined, [{ ...PLAN, name: 'x'.repeat(256) }]],
      [undefined, [{ ...PLAN, type: 'text/html"><script>' }]],
      [undefined, [{ ...PLAN, size: -1 }]],
      [undefined, [{ ...PLAN, size: 1.5 }]],
    ];
    for (const [image, attachments] of wrong) {
      const what = JSON.stringify(image ?? attachments);
      expect(withFiles(image, attachments).ok, what).toBe(false);
      // The schema refuses the same document saving would be handed.
      const forced: MaporaDocument = {
        ...base,
        formatVersion: '0.5.0',
        topics: base.topics.map((t) =>
          t.id === leaf
            ? {
                ...t,
                ...(image ? { image } : {}),
                ...(attachments ? { attachments } : {}),
              }
            : t,
        ),
      };
      expect(findViolations(forced).length, what).toBeGreaterThan(0);
      expect(validateDocument(JSON.parse(JSON.stringify(forced))).ok, what).toBe(false);
    }
  });

  it('travel through the CRDT and merge, last writer winning', () => {
    const doc = ok(withFiles(IMAGE, [PLAN]));
    const first = loroFactory.fromDocument('1', doc);
    expect(first.project().topics.find((t) => t.id === leaf)?.image).toEqual(IMAGE);
    const second = loroFactory.join('2', first.exportSnapshot());
    const topic = doc.topics.find((t) => t.id === leaf)!;
    const { id: _id, parent: _parent, order: _order, ...data } = topic;
    second.setData(leaf, {
      ...data,
      attachments: [PLAN, { ...PLAN, name: 'Second.pdf' }],
    });
    second.commit();
    first.importBytes(second.exportSince(undefined));
    const merged = first.project().topics.find((t) => t.id === leaf)!;
    expect(merged.attachments?.map((a) => a.name)).toEqual(['Plan ćč.pdf', 'Second.pdf']);
    expect(merged.image).toEqual(IMAGE);
  });
});

describe('two copies of one map, started separately', () => {
  it('are told apart from two replicas of one history - and not merged', async () => {
    const { joinStates, randomPeer } = await import('./loro.ts');
    const doc = syntheticDocument({ topics: 5 });
    const a = loroFactory.fromDocument(randomPeer(), doc);
    const b = loroFactory.fromDocument(randomPeer(), doc);
    // Same document, separate seeds: merged, every topic would be there twice.
    expect(a.sharesHistoryWith(b.exportSnapshot())).toBe(false);
    expect(
      joinStates(randomPeer(), [a.exportSnapshot(), b.exportSnapshot()]),
    ).toBeUndefined();
    // A replica that joined a's history, and changed it, is a's own.
    const c = loroFactory.join(randomPeer(), a.exportSnapshot());
    const leaf = doc.topics.find((t) => t.parent !== null)!.id;
    c.setData(leaf, { text: [{ t: 'changed' }], type: 'topic' });
    c.commit();
    expect(a.sharesHistoryWith(c.exportSnapshot())).toBe(true);
    const joined = joinStates(randomPeer(), [a.exportSnapshot(), c.exportSnapshot()])!;
    expect(joined.rootCount()).toBe(1);
    expect(joined.project().topics).toHaveLength(5);
    // Checked on a copy: a is untouched by the look.
    expect(a.rootCount()).toBe(1);
  });
});

describe('files a note refers to', () => {
  it('are kept by a save like a picture or an attachment', async () => {
    const { assetHref, assetOf, noteFiles } = await import('@mapora/core');
    const note = `Plan:\n![floor plan](${assetHref(A)})\nsee [quote.pdf](${assetHref(B)}) and [web](https://example.com)`;
    expect(noteFiles(note)).toEqual([A, B]);
    const doc = ok(
      apply(base, [{ op: 'patchTopic', id: leaf, patch: { note: [{ t: note }] } }], CTX),
    );
    expect(filesOf(doc)).toEqual(new Set([A, B]));
    expect(assetOf(`asset:${A}`)).toBe(A);
    for (const href of [
      `asset:${A.toUpperCase()}`,
      `asset:../${A}`,
      'asset:abc',
      `https://x/asset:${A}`,
    ]) {
      expect(assetOf(href), href).toBeUndefined();
    }
  });
});
