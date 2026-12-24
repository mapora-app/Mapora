/**
 * Files given to a topic - dropped on it, pasted, chosen in the panel - made
 * into its picture and its attachments. See ADR-0020.
 *
 * Every file is put with the map (`TopicFiles.add`) BEFORE the topic is
 * changed to refer to it; what this returns is what the topic gets, and the
 * caller makes the edit after. Decoding a picture needs a browser, so it is
 * handed in; the rest is pure, and tests without one.
 */
import {
  attachmentProblem,
  type Attachment,
  type Topic,
  type TopicImage,
} from '@mapora/core';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_IMAGE_BYTES,
  attachmentName,
  imageTypeOf,
  shownSize,
  sizeLabel,
  type ImageSize,
} from './file-kinds.ts';

/** Where a map keeps its files: the session, in both shells. */
export interface TopicFiles {
  /** Keep `bytes` with the map; returns the name a topic refers to them by. */
  add(bytes: Uint8Array): Promise<string>;
  /** The bytes, checked against their name - or `undefined` when they are nowhere. */
  read(name: string): Promise<Uint8Array | undefined>;
}

/** A file as given: its name, the type it came with, and its bytes. */
export interface GivenFile {
  readonly name: string;
  readonly type: string;
  readonly bytes: Uint8Array;
}

/** A picture's own size, from decoding it - which refuses what is not one. */
export type DecodeSize = (
  bytes: Uint8Array,
  type: TopicImage['type'],
) => Promise<{ width: number; height: number }>;

/**
 * - `auto`: the first picture becomes the topic's picture, replacing any it
 *   had; everything else is attached. What a drop or a paste does.
 * - `picture`: the first picture becomes the topic's picture; anything that
 *   is not one is refused.
 * - `attachment`: everything is attached, pictures too.
 */
export type AttachMode = 'auto' | 'picture' | 'attachment';

export interface Attached {
  readonly image?: TopicImage;
  /** New attachments only, in the order given. */
  readonly attachments: readonly Attachment[];
  /** One sentence per file not taken, saying why. */
  readonly refused: readonly string[];
}

/** Put `given` with the map and say what `topic` gets. Nothing is changed on the topic here. */
export async function attachFiles(
  given: readonly GivenFile[],
  files: TopicFiles,
  decode: DecodeSize,
  mode: AttachMode = 'auto',
  size: ImageSize = 'medium',
): Promise<Attached> {
  let image: TopicImage | undefined;
  const attachments: Attachment[] = [];
  const refused: string[] = [];

  for (const file of given) {
    const shown = attachmentName(file.name) ?? 'Untitled';
    const pictureType = imageTypeOf(file.bytes);
    if (mode !== 'attachment' && image === undefined && pictureType !== undefined) {
      if (file.bytes.length > MAX_IMAGE_BYTES) {
        refused.push(
          `"${shown}" is ${sizeLabel(file.bytes.length)} - a picture can be at most ${sizeLabel(MAX_IMAGE_BYTES)}.`,
        );
        continue;
      }
      let natural: { width: number; height: number };
      try {
        natural = await decode(file.bytes, pictureType);
      } catch {
        refused.push(`"${shown}" could not be read as a picture.`);
        continue;
      }
      const sha256 = await files.add(file.bytes);
      image = {
        sha256,
        type: pictureType,
        ...shownSize(natural.width, natural.height, size),
      };
      continue;
    }
    if (mode === 'picture') {
      refused.push(
        pictureType === undefined
          ? `"${shown}" is not a PNG, JPEG, GIF or WebP picture.`
          : `"${shown}" was not used: a topic has one picture.`,
      );
      continue;
    }
    if (file.bytes.length > MAX_ATTACHMENT_BYTES) {
      refused.push(
        `"${shown}" is ${sizeLabel(file.bytes.length)} - an attachment can be at most ${sizeLabel(MAX_ATTACHMENT_BYTES)}.`,
      );
      continue;
    }
    const sha256 = await files.add(file.bytes);
    const attachment: Attachment = {
      name: shown,
      sha256,
      type: file.type,
      size: file.bytes.length,
    };
    // A type the browser made up, or none, is recorded as plain bytes.
    attachments.push(
      attachmentProblem(attachment) === undefined
        ? attachment
        : { ...attachment, type: 'application/octet-stream' },
    );
  }
  return { ...(image !== undefined ? { image } : {}), attachments, refused };
}

/** The patch that gives `topic` what `attachFiles` returned, added to what it has. */
export function attachedPatch(
  topic: Topic,
  attached: Attached,
): { image?: TopicImage; attachments?: readonly Attachment[] } {
  return {
    ...(attached.image !== undefined ? { image: attached.image } : {}),
    ...(attached.attachments.length > 0
      ? { attachments: [...(topic.attachments ?? []), ...attached.attachments] }
      : {}),
  };
}

/** Files from a drop, a paste or a picker, read whole. */
export async function givenFrom(files: readonly File[]): Promise<GivenFile[]> {
  return Promise.all(
    files.map(async (file) => ({
      name: file.name,
      type: file.type,
      bytes: new Uint8Array(await file.arrayBuffer()),
    })),
  );
}
