/**
 * The CRDT port and its Loro adapter. See ADR-0002 and
 * docs/04-collaboration-and-crdt.md.
 *
 * `packages/core` never imports this package: the port boundary is what keeps
 * the engine pure and keeps the Loro decision swappable.
 */
export type { CrdtDocument, CrdtFactory, CrdtVersion } from './port.ts';
export { canonicalBytes, joinStates, loroFactory, randomPeer } from './loro.ts';
export {
  DEFAULT_CONFIG,
  describe,
  runFuzz,
  shrink,
  type FuzzConfig,
  type FuzzFailure,
  type FuzzResult,
} from './fuzz.ts';
