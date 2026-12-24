/**
 * Sibling order keys. See ADR-0013.
 *
 * `order` in `document.json` is derived from converged sibling POSITION, not
 * from a CRDT's fractional index. One implementation, here, used by both the
 * operation model and the Loro projection - the alternative was two schemes
 * that agree only by coincidence.
 *
 * Base36 and zero-padded so lexicographic comparison equals numeric order. Four
 * digits covers 1.6M siblings under one parent; beyond that the key widens,
 * which breaks lexicographic ordering, so it is a hard error instead.
 */
import type { FractionalIndex } from '@mapora/schema';

const WIDTH = 4;
export const MAX_SIBLINGS = 36 ** WIDTH;

export function orderKeyAt(position: number): FractionalIndex {
  if (!Number.isInteger(position) || position < 0) {
    throw new RangeError(
      `sibling position must be a non-negative integer, got ${position}`,
    );
  }
  if (position >= MAX_SIBLINGS) {
    throw new RangeError(
      `sibling position ${position} exceeds ${MAX_SIBLINGS}; a wider key would break ordering`,
    );
  }
  return position.toString(36).padStart(WIDTH, '0') as FractionalIndex;
}
