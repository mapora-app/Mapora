/**
 * The rules for a topic's image and attachments, in code - for the invariant,
 * so an agent cannot write one that saving would refuse, and for whatever
 * reads or writes the files. The schema says the same. See ADR-0020.
 */
import type { Attachment, MaporaDocument, TopicImage } from '@mapora/schema';

/** A file's name in the map's `assets/`: the SHA-256 of its bytes, lowercase hex. */
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Pictures, by the type their first bytes say. Not SVG: it can run script. */
export const IMAGE_TYPES: readonly TopicImage['type'][] = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
];

/** The largest side a picture is shown at. Bigger is a poster, not a topic. */
export const MAX_IMAGE_SIDE = 4096;

/** A media type as a browser reports one: `type/subtype`, nothing else. */
const MEDIA_TYPE = /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/;

/** A plain name - shown, and offered as a copy's name - never a path. */
const PLAIN_NAME = /^[^/\\\x00-\x1f\x7f]+$/;

export function isFileName(name: string): boolean {
  return SHA256_HEX.test(name);
}

/** Why `image` is not one, or `undefined` when it is. */
export function imageProblem(image: TopicImage): string | undefined {
  if (!isFileName(image.sha256)) return 'its file is not named by a SHA-256';
  if (!IMAGE_TYPES.includes(image.type))
    return `${JSON.stringify(image.type)} is not a picture type`;
  for (const side of [image.width, image.height]) {
    if (!Number.isFinite(side) || side < 1 || side > MAX_IMAGE_SIDE) {
      return `it is shown ${image.width} by ${image.height}, outside 1 to ${MAX_IMAGE_SIDE}`;
    }
  }
  return undefined;
}

/** Why `attachment` is not one, or `undefined` when it is. */
export function attachmentProblem(attachment: Attachment): string | undefined {
  const { name } = attachment;
  if (!PLAIN_NAME.test(name) || name === '.' || name === '..' || [...name].length > 255) {
    return `${JSON.stringify(name)} is not a plain file name`;
  }
  if (!isFileName(attachment.sha256)) return `${name} is not named by a SHA-256`;
  if (!MEDIA_TYPE.test(attachment.type) || attachment.type.length > 255) {
    return `${name} has ${JSON.stringify(attachment.type)} for a type`;
  }
  if (!Number.isSafeInteger(attachment.size) || attachment.size < 0) {
    return `${name} is ${attachment.size} bytes`;
  }
  return undefined;
}

/**
 * How a note refers to one of the map's files: `asset:<sha256>` - a picture
 * as `![photo.png](asset:…)`, any other file as `[report.pdf](asset:…)`. Plain
 * Markdown, so an agent or a text editor reads it as a link, and where it
 * stands in the note is where the file is. See ADR-0022.
 */
export const ASSET_SCHEME = 'asset:';

const ASSET_HREF = /^asset:([0-9a-f]{64})$/;
const ASSET_IN_TEXT = /asset:([0-9a-f]{64})/g;

/** The link to a file of the map, for a note. */
export function assetHref(sha256: string): string {
  if (!isFileName(sha256)) throw new Error(`not a file name: ${JSON.stringify(sha256)}`);
  return `${ASSET_SCHEME}${sha256}`;
}

/** The file a link names, if it names one of the map's files - and nothing else. */
export function assetOf(href: string): string | undefined {
  return ASSET_HREF.exec(href.trim())?.[1];
}

/** Every file a note's text refers to. A mention inside a code block counts too: keeping a file too many is harmless. */
export function noteFiles(text: string): string[] {
  return [...text.matchAll(ASSET_IN_TEXT)].map((match) => match[1]!);
}

/** Every file the map's topics refer to - what a save must make sure its folder holds. */
export function filesOf(document: MaporaDocument): Set<string> {
  const files = new Set<string>();
  for (const topic of document.topics) {
    if (topic.image !== undefined) files.add(topic.image.sha256);
    for (const attachment of topic.attachments ?? []) files.add(attachment.sha256);
    for (const run of topic.note ?? [])
      for (const name of noteFiles(run.t)) files.add(name);
  }
  return files;
}
