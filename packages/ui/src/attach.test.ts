import { describe, expect, it } from 'vitest';
import { syntheticDocument, type Attachment, type Topic } from '@mapora/core';
import { attachFiles, attachedPatch, type GivenFile, type TopicFiles } from './attach.ts';
import {
  MAX_IMAGE_BYTES,
  attachmentName,
  imageTypeOf,
  shownSize,
  sizeLabel,
  sizeNameOf,
} from './file-kinds.ts';
import { removeAttachment, removePicture, resizePicture } from './topic-edits.ts';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
const GIF = new TextEncoder().encode('GIF89a....');
const WEBP = new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 ');
const SVG = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>',
);
const PDF = new TextEncoder().encode('%PDF-1.7');

/** Files kept in memory, named by position - and every add remembered, in order. */
function memoryFiles(): TopicFiles & { added: Uint8Array[] } {
  const added: Uint8Array[] = [];
  return {
    added,
    add: (bytes) => {
      added.push(bytes);
      return Promise.resolve(String(added.length - 1).padStart(64, '0'));
    },
    read: () => Promise.resolve(undefined),
  };
}
const decode = () => Promise.resolve({ width: 1200, height: 600 });
const file = (name: string, bytes: Uint8Array, type = ''): GivenFile => ({
  name,
  type,
  bytes,
});

describe('what a file is', () => {
  it('is decided from its first bytes, never its name', () => {
    expect(imageTypeOf(PNG)).toBe('image/png');
    expect(imageTypeOf(JPEG)).toBe('image/jpeg');
    expect(imageTypeOf(GIF)).toBe('image/gif');
    expect(imageTypeOf(WEBP)).toBe('image/webp');
    // An SVG is a document that can run script: not a picture here.
    expect(imageTypeOf(SVG)).toBeUndefined();
    expect(imageTypeOf(PDF)).toBeUndefined();
    expect(imageTypeOf(new Uint8Array())).toBeUndefined();
  });

  it('is shown shrunk to fit, never enlarged, in whole units', () => {
    expect(shownSize(1200, 600)).toEqual({ width: 240, height: 120 });
    expect(shownSize(1200, 600, 'small')).toEqual({ width: 120, height: 60 });
    expect(shownSize(100, 50, 'large')).toEqual({ width: 100, height: 50 });
    expect(shownSize(4000, 3)).toEqual({ width: 240, height: 8 });
    expect(sizeNameOf(240, 120)).toBe('medium');
    expect(sizeNameOf(60, 120)).toBe('small');
  });

  it('keeps an attachment name plain: no path, no control characters', () => {
    expect(attachmentName('C:\\Users\\me\\Plan.pdf')).toBe('Plan.pdf');
    expect(attachmentName('../../evil.exe')).toBe('evil.exe');
    expect(attachmentName('a\u0000b\u001fc.txt')).toBe('abc.txt');
    expect(attachmentName('..')).toBeUndefined();
    expect(attachmentName('  ')).toBeUndefined();
    expect([...attachmentName('ć'.repeat(300))!].length).toBe(255);
    expect(sizeLabel(48213)).toBe('47 KB');
  });
});

describe('files given to a topic', () => {
  it('make the first picture its picture and attach the rest - each kept with the map first', async () => {
    const files = memoryFiles();
    const result = await attachFiles(
      [
        file('photo.png', PNG, 'image/png'),
        file('Plan.pdf', PDF, 'application/pdf'),
        file('b.jpg', JPEG),
      ],
      files,
      decode,
    );
    expect(result.image).toEqual({
      sha256: '0'.repeat(64),
      type: 'image/png',
      width: 240,
      height: 120,
    });
    expect(result.attachments.map((a) => [a.name, a.type, a.size])).toEqual([
      ['Plan.pdf', 'application/pdf', PDF.length],
      // A second picture is attached, not a second picture.
      ['b.jpg', 'application/octet-stream', JPEG.length],
    ]);
    expect(files.added).toHaveLength(3);
    expect(result.refused).toEqual([]);
  });

  it('take a picture by its bytes: a PNG named .txt is a picture, an SVG named .png is not', async () => {
    const result = await attachFiles(
      [file('fake.png', SVG, 'image/png'), file('real.txt', PNG, 'text/plain')],
      memoryFiles(),
      decode,
    );
    expect(result.image?.type).toBe('image/png');
    expect(result.attachments.map((a) => a.name)).toEqual(['fake.png']);
  });

  it('refuse what is not a picture when a picture is asked for - and keep nothing of it', async () => {
    const files = memoryFiles();
    const result = await attachFiles([file('Plan.pdf', PDF)], files, decode, 'picture');
    expect(result.image).toBeUndefined();
    expect(result.attachments).toEqual([]);
    expect(result.refused[0]).toMatch(/is not a PNG, JPEG, GIF or WebP picture/);
    expect(files.added).toEqual([]);
  });

  it('refuse a picture that will not decode, or is too large', async () => {
    const files = memoryFiles();
    const broken = await attachFiles([file('x.png', PNG)], files, () =>
      Promise.reject(new Error('bad')),
    );
    expect(broken.refused[0]).toMatch(/could not be read as a picture/);
    const huge = new Uint8Array(MAX_IMAGE_BYTES + 1);
    huge.set(PNG);
    const big = await attachFiles([file('big.png', huge)], files, decode);
    expect(big.refused[0]).toMatch(/a picture can be at most 20 MB/);
    expect(files.added).toEqual([]);
  });

  it('attach pictures too, when attaching is asked for', async () => {
    const result = await attachFiles(
      [file('photo.png', PNG)],
      memoryFiles(),
      decode,
      'attachment',
    );
    expect(result.image).toBeUndefined();
    expect(result.attachments).toHaveLength(1);
  });

  it('are added to what the topic has, in order', () => {
    const had: Attachment = {
      name: 'Old.txt',
      sha256: '1'.repeat(64),
      type: 'text/plain',
      size: 1,
    };
    const topic = { ...syntheticDocument({ topics: 1 }).topics[0]!, attachments: [had] };
    const added: Attachment = { ...had, name: 'New.txt' };
    expect(attachedPatch(topic, { attachments: [added], refused: [] })).toEqual({
      attachments: [had, added],
    });
    expect(attachedPatch(topic, { attachments: [], refused: ['x'] })).toEqual({});
  });
});

describe('the panel taking them off', () => {
  const base = syntheticDocument({ topics: 1 }).topics[0]!;
  const a = (name: string): Attachment => ({
    name,
    sha256: 'a'.repeat(64),
    type: 'text/plain',
    size: 1,
  });
  const topic: Topic = {
    ...base,
    image: { sha256: 'b'.repeat(64), type: 'image/png', width: 240, height: 120 },
    attachments: [a('One'), a('Two')],
  };

  it('takes the picture off, and resizes it', () => {
    expect(removePicture(topic)).toEqual([
      { op: 'patchTopic', id: topic.id, patch: { image: undefined } },
    ]);
    expect(removePicture(base)).toEqual([]);
    expect(resizePicture(topic, 120, 60)[0]).toMatchObject({
      patch: { image: { width: 120, height: 60, sha256: 'b'.repeat(64) } },
    });
    expect(resizePicture(topic, 240, 120)).toEqual([]);
  });

  it('takes off the one attachment asked for, and the list with the last', () => {
    expect(removeAttachment(topic, 0)[0]).toMatchObject({
      patch: { attachments: [a('Two')] },
    });
    const one = { ...topic, attachments: [a('One')] };
    expect(removeAttachment(one, 0)[0]).toMatchObject({
      patch: { attachments: undefined },
    });
    expect(removeAttachment(topic, 5)).toEqual([]);
  });
});

describe('a file name that reads as something else', () => {
  it('loses what does not show - a direction override, invisible tags', () => {
    expect(attachmentName('invoice\u202Efdp.exe')).toBe('invoicefdp.exe');
    expect(attachmentName(`report${String.fromCodePoint(0xe0068, 0xe0069)}.pdf`)).toBe(
      'report.pdf',
    );
    expect(attachmentName('\u200B\u200B')).toBeUndefined();
  });
});
