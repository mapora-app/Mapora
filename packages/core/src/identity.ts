/**
 * Topic identity. See ADR-0008.
 *
 * Two levels:
 *   - a canonical id: opaque, 128 bits, Crockford base32, minted locally, never
 *     parsed for meaning. This is what the format, the CRDT and the agent API use.
 *   - a short alias: DERIVED from the canonical id as the shortest unambiguous
 *     prefix within a document (git's short-hash model), minimum 3 characters.
 *
 * Sequential aliases (t1, t2) were rejected: two replicas editing offline would
 * both mint `t7` for different topics, and the merge would be ambiguous exactly
 * when merging matters most. Derived aliases converge without coordination,
 * because every replica computes them from identical state with the same pure
 * function.
 *
 * Nothing here mints randomness. Minting is the caller's job - core is pure, so
 * the bytes arrive as a parameter.
 */
import {
  ALIAS_MIN_LENGTH,
  BASE32_ALPHABET,
  ID_BODY_LENGTH,
  type Alias,
  type DocumentId,
  type ProposalId,
  type RelationId,
  type TopicId,
} from '@mapora/schema';

const ID_BYTES = 16;

export type IdPrefix = 't' | 'doc' | 'r' | 'p';

const BODY_RE = /^[0-9abcdefghjkmnpqrstvwxyz]{26}$/;

/**
 * Encode 16 bytes as a 26-character Crockford base32 body.
 *
 * 26 characters carry 130 bits; the low 2 bits of the last character are always
 * zero. Encoding is big-endian and total, so the same bytes always give the same
 * id on every platform.
 */
export function encodeIdBody(bytes: Uint8Array): string {
  if (bytes.length !== ID_BYTES) {
    throw new RangeError(`identity needs exactly ${ID_BYTES} bytes, got ${bytes.length}`);
  }
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += BASE32_ALPHABET[(acc >>> bits) & 0x1f];
    }
  }
  if (bits > 0) {
    // Pad the final partial group with zero bits.
    out += BASE32_ALPHABET[(acc << (5 - bits)) & 0x1f];
  }
  if (out.length !== ID_BODY_LENGTH) {
    throw new Error(`encoder produced ${out.length} chars, expected ${ID_BODY_LENGTH}`);
  }
  return out;
}

function make(prefix: IdPrefix, bytes: Uint8Array): string {
  return `${prefix}_${encodeIdBody(bytes)}`;
}

export function topicIdFromBytes(bytes: Uint8Array): TopicId {
  return make('t', bytes) as TopicId;
}
export function documentIdFromBytes(bytes: Uint8Array): DocumentId {
  return make('doc', bytes) as DocumentId;
}
export function relationIdFromBytes(bytes: Uint8Array): RelationId {
  return make('r', bytes) as RelationId;
}
export function proposalIdFromBytes(bytes: Uint8Array): ProposalId {
  return make('p', bytes) as ProposalId;
}

export function isTopicId(value: string): value is TopicId {
  return value.startsWith('t_') && BODY_RE.test(value.slice(2));
}
export function isDocumentId(value: string): value is DocumentId {
  return value.startsWith('doc_') && BODY_RE.test(value.slice(4));
}
export function isRelationId(value: string): value is RelationId {
  return value.startsWith('r_') && BODY_RE.test(value.slice(2));
}
export function isProposalId(value: string): value is ProposalId {
  return value.startsWith('p_') && BODY_RE.test(value.slice(2));
}

/** The opaque part, with the type prefix removed. */
export function idBody(id: string): string {
  const underscore = id.indexOf('_');
  if (underscore < 0) throw new TypeError(`not an id: ${id}`);
  return id.slice(underscore + 1);
}

function commonPrefixLength(a: string, b: string): number {
  const limit = Math.min(a.length, b.length);
  let i = 0;
  while (i < limit && a[i] === b[i]) i++;
  return i;
}

/**
 * Derive a short alias for every topic id in a document.
 *
 * Pure and order-independent: the result depends only on the SET of ids, so two
 * replicas holding converged state compute identical aliases.
 *
 * Aliases can lengthen when a topic is added, which is why they are display and
 * convenience identifiers only - anything persisted or sent over the API uses
 * the canonical id.
 */
export function deriveAliases(ids: Iterable<TopicId>): ReadonlyMap<TopicId, Alias> {
  const unique = [...new Set(ids)];
  const bodies = unique.map((id) => ({ id, body: idBody(id) }));
  bodies.sort((a, b) => (a.body < b.body ? -1 : a.body > b.body ? 1 : 0));

  const result = new Map<TopicId, Alias>();
  for (let i = 0; i < bodies.length; i++) {
    const here = bodies[i]!;
    let needed: number = ALIAS_MIN_LENGTH;

    const before = i > 0 ? bodies[i - 1] : undefined;
    if (before !== undefined) {
      needed = Math.max(needed, commonPrefixLength(before.body, here.body) + 1);
    }
    const after = i + 1 < bodies.length ? bodies[i + 1] : undefined;
    if (after !== undefined) {
      needed = Math.max(needed, commonPrefixLength(here.body, after.body) + 1);
    }

    const length = Math.min(needed, here.body.length);
    result.set(here.id, `t${here.body.slice(0, length)}` as Alias);
  }
  return result;
}

/**
 * Resolve an alias back to its topic id.
 *
 * Returns undefined when nothing matches or when the alias is ambiguous -
 * ambiguity is never resolved by picking one, because picking would be a silent
 * wrong answer in exactly the case a human typed a stale alias.
 */
export function resolveAlias(alias: string, ids: Iterable<TopicId>): TopicId | undefined {
  if (!alias.startsWith('t')) return undefined;
  const wanted = alias.slice(1);
  if (wanted.length === 0) return undefined;

  let found: TopicId | undefined;
  for (const id of ids) {
    if (idBody(id).startsWith(wanted)) {
      if (found !== undefined) return undefined; // ambiguous
      found = id;
    }
  }
  return found;
}
