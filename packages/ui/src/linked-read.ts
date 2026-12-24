/**
 * A linked map, read to be shown in place - and only read. A saved map is
 * peeked at: its last complete save, with no recovery and nothing written,
 * since showing a map is not opening it. A `.mmap` is imported in memory and
 * goes nowhere. See ADR-0019.
 *
 * Shared by both shells, which differ only in how they reach the file.
 */
import { importMmap } from '@mapora/convert';
import type { MaporaDocument, Instant } from '@mapora/core';
import { peekContainer, type FileStore } from '@mapora/persist';

export type LinkedSource =
  | { readonly kind: 'container'; readonly store: FileStore }
  | { readonly kind: 'mmap'; readonly bytes: Uint8Array };

export async function readLinkedMap(
  source: LinkedSource,
  now: Instant,
): Promise<MaporaDocument> {
  return source.kind === 'container'
    ? peekContainer(source.store)
    : importMmap(source.bytes, { now }).document;
}
