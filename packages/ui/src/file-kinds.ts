import { withoutInvisible } from '@mapora/core';

/**
 * What a file given to a topic is - decided from its bytes, never from its
 * name or the type it claims - and the limits on it. See ADR-0020.
 *
 * Pure, so the rules test without a browser; decoding a picture, which does
 * need one, is the caller's.
 */

export type ImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

/** A picture larger than this is refused rather than drawn on every repaint. */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** An attachment larger than this is refused: it is read whole into memory to be hashed. */
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;

/** How big a picture is shown, at most, on either side - world units, which are CSS pixels at 100%. */
export const IMAGE_SIZES = { small: 120, medium: 240, large: 400 } as const;
export type ImageSize = keyof typeof IMAGE_SIZES;

/** Smallest side a picture is shown at: below it, it is a speck. */
const MIN_SIDE = 8;

function startsWith(bytes: Uint8Array, prefix: readonly number[], at = 0): boolean {
  if (bytes.length < at + prefix.length) return false;
  return prefix.every((b, i) => bytes[at + i] === b);
}

const ascii = (text: string): number[] => [...text].map((c) => c.charCodeAt(0));

/**
 * The picture type these bytes are, or `undefined` for anything else - an SVG
 * above all, which is a document that can run script and fetch from the
 * network, not a picture.
 */
export function imageTypeOf(bytes: Uint8Array): ImageType | undefined {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) {
    return 'image/gif';
  }
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) {
    return 'image/webp';
  }
  return undefined;
}

/**
 * The size to show a picture at: its own, shrunk to fit `size` on its longer
 * side, never enlarged. Whole units, so a saved map does not carry 239.99997.
 */
export function shownSize(
  naturalWidth: number,
  naturalHeight: number,
  size: ImageSize = 'medium',
): { width: number; height: number } {
  const longest = IMAGE_SIZES[size];
  const scale = Math.min(1, longest / Math.max(naturalWidth, naturalHeight, 1));
  return {
    width: Math.max(MIN_SIDE, Math.round(naturalWidth * scale)),
    height: Math.max(MIN_SIDE, Math.round(naturalHeight * scale)),
  };
}

/** Which of `IMAGE_SIZES` a shown size was made with - the nearest, for a size chosen elsewhere. */
export function sizeNameOf(width: number, height: number): ImageSize {
  const longest = Math.max(width, height);
  let best: ImageSize = 'medium';
  for (const name of Object.keys(IMAGE_SIZES) as ImageSize[]) {
    if (Math.abs(IMAGE_SIZES[name] - longest) < Math.abs(IMAGE_SIZES[best] - longest)) {
      best = name;
    }
  }
  return best;
}

/**
 * An attachment's name as kept: the last part of whatever path it came with,
 * without control characters, at most 255 characters - or `undefined` when
 * nothing usable is left. It is shown, and offered as the name of a copy;
 * it never names a place.
 */
export function attachmentName(given: string): string | undefined {
  const last = given.split(/[\\/]/).pop() ?? '';
  // Controls, and everything else that does not show - a direction override
  // makes `invoice‮fdp.exe` read as `invoiceexe.pdf`.
  const clean = withoutInvisible(last).trim();
  if (clean === '' || clean === '.' || clean === '..') return undefined;
  return [...clean].slice(0, 255).join('');
}

/** "48 KB" - for a list of attachments, not an exact count. */
export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
