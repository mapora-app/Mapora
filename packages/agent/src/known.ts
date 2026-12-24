/**
 * The maps an agent may know of (ADR-0038): that they exist, what they are
 * called, and what the person says of them - never what is in them. An agent
 * may link a topic to one of these, by its id, and to nothing else.
 *
 * The list is the person's and the host keeps it, as it works out the path a
 * link holds: an agent never names a place on the disk.
 */
export interface KnownMap {
  readonly id: string;
  /** Its folder's name: what the person calls it. */
  readonly name: string;
  /** What the person says it is about. */
  readonly about?: string;
  /** The link to it from the agent's own map. Absent when there can be none: it is on another drive. */
  readonly href?: string;
}

export interface MapList {
  /** How the person puts a map on the list, as a line they run themselves. */
  readonly how: string;
  /** As it is now: every map on the list that is where it was, but for the agent's own. */
  read(): Promise<{
    readonly maps: readonly KnownMap[];
    /** How many are on the list and not there now, or not the map they were. */
    readonly gone: number;
  }>;
}
