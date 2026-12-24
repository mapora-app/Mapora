/**
 * What a topic's link may be. Three kinds, and nothing else:
 *
 * - `map`: another map, as a path RELATIVE to the folder this map is in -
 *   `Health.mapora`, `Work/Plan.mapora`, `../Old/Notes.mmap`. Relative, so a
 *   folder of maps linked to each other can move, be synced or be copied
 *   whole and still work. Forward slashes, always; no drive, no root.
 * - `web`: an `http` or `https` address.
 * - `mail`: a `mailto` address.
 *
 * Not `file:`, not `javascript:`, not an absolute path. A map is a file
 * someone may have sent you, and a link that could name anything on the
 * machine, or run something, is a link that eventually will. The schema's
 * pattern says the same; this is the rule in code, for the invariant and for
 * whoever follows a link.
 */
export type LinkKind = 'map' | 'web' | 'mail';

/** One path segment: a name Windows allows, or `..` / `.`. */
const SEGMENT = /^[^/\\:*?"<>|\x00-\x1f]+$/;

/** The last segment of a map path: a Mapora folder or a MindManager file. */
const MAP_NAME = /\.(mapora|mmap)$/i;

export function linkKind(href: string): LinkKind | undefined {
  if (/^https?:\/\/\S+$/i.test(href)) return 'web';
  if (/^mailto:\S+$/i.test(href)) return 'mail';
  const segments = href.split('/');
  if (segments.some((segment) => !SEGMENT.test(segment))) return undefined;
  return MAP_NAME.test(segments[segments.length - 1]!) ? 'map' : undefined;
}

/** A `.mapora` folder - a map Mapora saved - rather than a `.mmap` to import. */
export function isContainerName(name: string): boolean {
  return /\.mapora$/i.test(name);
}

/**
 * Why `link` is not one an agent's change may carry - or undefined when it
 * is. A Mapora map by its relative path and nothing else: never an address,
 * which could take what is in the map out of it, nor a file to import.
 */
export function proposedLinkProblem(link: unknown): string | undefined {
  if (typeof link !== 'object' || link === null || Array.isArray(link))
    return 'link must be an object';
  if (Object.keys(link).some((key) => key !== 'href')) return 'a link is only its href';
  const { href } = link as { readonly href?: unknown };
  return typeof href === 'string' &&
    href.length <= 2048 &&
    linkKind(href) === 'map' &&
    isContainerName(href)
    ? undefined
    : 'an agent may link a topic to a Mapora map, and to nothing else';
}

/**
 * Where a map link leads, as path segments from the same root `base` is
 * counted from: `base` is the folder the linking map is in. `undefined` when
 * the link is not a map path, or climbs above that root - the root is as far
 * as a link may reach (in the browser, the folder you chose for your maps).
 */
export function resolveMapLink(
  base: readonly string[],
  href: string,
): string[] | undefined {
  if (linkKind(href) !== 'map') return undefined;
  const at = [...base];
  for (const segment of href.split('/')) {
    if (segment === '.') continue;
    if (segment === '..') {
      if (at.length === 0) return undefined;
      at.pop();
      continue;
    }
    at.push(segment);
  }
  return at;
}

/**
 * The link from a map in the folder `from` to the map at `to`, both as
 * segments from one root: `Plan.mapora`, or `../Work/Plan.mapora`.
 */
export function relativeMapLink(from: readonly string[], to: readonly string[]): string {
  let shared = 0;
  while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) {
    shared++;
  }
  return [...Array<string>(from.length - shared).fill('..'), ...to.slice(shared)].join(
    '/',
  );
}
