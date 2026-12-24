/**
 * The maps an agent may read beside its own: those its map links to, those
 * they link to, and so on - each only where the person allowed it (ADR-0037).
 *
 * Read, and nothing more. An agent writes to the one map it was started on.
 *
 * How a link is followed, and what the person allowed, is the host's: this
 * package reaches no file system. Here is only the walk, which starts at a
 * map and goes no further through one it may not read.
 */
import { isContainerName, linkKind, type MaporaDocument, type Topic } from '@mapora/core';

/** Where a link led. `place` is the host's own name for where the map is: the same map, the same place. */
export type Followed =
  | { readonly kind: 'map'; readonly place: string; readonly document: MaporaDocument }
  /** There, and its person has not said agents on this map may read it. */
  | { readonly kind: 'not-allowed' }
  | { readonly kind: 'unreadable'; readonly why: string };

export interface MapReader {
  /** Where the map the walk starts from is. */
  readonly home: string;
  /** How the person lets an agent read more of them, as a line they run themselves. */
  readonly how?: string;
  /** Follow `href`, a link in the map at `from`. Never throws for a map that is not there. */
  follow(from: string, href: string): Promise<Followed>;
}

export interface LinkedMap {
  readonly place: string;
  /** Its folder's name: what the person calls it. */
  readonly name: string;
  readonly document: MaporaDocument;
  /** The first topic found that links to it, and the map that is in when it is not the first one. */
  readonly topic: Topic;
  readonly through?: string;
}

export interface ClosedLink {
  readonly name: string;
  readonly topic: Topic;
  readonly through?: string;
  /** Why it cannot be read. Absent when the person has not allowed it. */
  readonly why?: string;
}

export interface Linked {
  /** Nearest first. */
  readonly maps: readonly LinkedMap[];
  readonly closed: readonly ClosedLink[];
  /** There are more links than one walk follows. */
  readonly more: boolean;
}

/** Most maps one walk reads, and most links it follows to find them. */
export const MAX_LINKED_MAPS = 100;
export const MAX_LINKS = 1000;

const nameOf = (href: string) =>
  href.slice(href.lastIndexOf('/') + 1).replace(/\.\w+$/, '');

export async function walkLinked(
  start: MaporaDocument,
  reader: MapReader,
): Promise<Linked> {
  const maps: LinkedMap[] = [];
  const closed: ClosedLink[] = [];
  const places = new Set([reader.home]);
  const ids = new Set([start.id]);
  const queue: { place: string; document: MaporaDocument; id?: string }[] = [
    { place: reader.home, document: start },
  ];
  let followed = 0;
  for (let at = 0; at < queue.length; at++) {
    const { place, document, id } = queue[at]!;
    const seen = new Set<string>();
    for (const topic of document.topics) {
      const href = topic.link?.href;
      if (href === undefined || linkKind(href) !== 'map' || seen.has(href)) continue;
      seen.add(href);
      if (maps.length >= MAX_LINKED_MAPS || followed >= MAX_LINKS) {
        return { maps, closed, more: true };
      }
      followed++;
      const found = {
        name: nameOf(href),
        topic,
        ...(id !== undefined ? { through: id } : {}),
      };
      if (!isContainerName(href)) {
        closed.push({
          ...found,
          why: 'it is a MindManager file - Mapora has to import it first',
        });
        continue;
      }
      const led = await reader.follow(place, href);
      if (led.kind === 'not-allowed') closed.push(found);
      else if (led.kind === 'unreadable') closed.push({ ...found, why: led.why });
      else if (places.has(led.place)) continue;
      else if (ids.has(led.document.id)) {
        // An agent names a map by its id, and one id must mean one map.
        closed.push({ ...found, why: 'it is a copy of another of these maps' });
      } else {
        places.add(led.place);
        ids.add(led.document.id);
        maps.push({ place: led.place, document: led.document, ...found });
        queue.push({ place: led.place, document: led.document, id: led.document.id });
      }
    }
  }
  return { maps, closed, more: false };
}
