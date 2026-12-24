/**
 * A linked map shown in place: its topics under the topic that links to it,
 * to read without leaving - "Show here". See ADR-0019.
 *
 * The linking topic stands for the other map's central topic, so that map's
 * top-level topics appear as its subtopics, after its own. What is grafted is
 * a SNAPSHOT, read when shown, and it is never part of the map being edited:
 * this builds a second document, the one that is laid out and drawn, while
 * every edit, undo, save and merge still sees only the map's own. A topic
 * from the other map is read-only here - opening that map is how to change it.
 *
 * Its ids are the linking topic's and its own joined by `::`, which no real
 * id contains, so two maps' ids can never meet - and the same goes for its
 * tags, markers and fields, whose labels might mean something else here.
 * Its own links are left off: they are paths from ITS folder, not this one's,
 * and followed from here they would lead somewhere else.
 *
 * Pure: tested in Node.
 */
import type {
  MaporaDocument,
  FieldValue,
  Relation,
  RelationId,
  Topic,
  TopicId,
} from '@mapora/core';

/** Between the linking topic's id and a shown topic's own. */
export const SHOWN_SEPARATOR = '::';

export interface Expansion {
  /** The link it was shown for. A topic whose link has since changed shows nothing. */
  readonly href: string;
  /** The linked map, as it was when shown. */
  readonly document: MaporaDocument;
}

/** A shown topic's id - or a tag's, a marker's, a field's - under `from`. */
export function shownId<T extends string>(from: TopicId, id: string): T {
  return `${from}${SHOWN_SEPARATOR}${id}` as T;
}

/** Whether `id` belongs to a map shown here rather than to this one. */
export function isShownFromElsewhere(id: string): boolean {
  return id.includes(SHOWN_SEPARATOR);
}

/** The linking topic, and the id in its own map, of a shown topic. */
export function shownOrigin(id: string): { from: TopicId; id: TopicId } | undefined {
  const at = id.indexOf(SHOWN_SEPARATOR);
  if (at === -1) return undefined;
  return {
    from: id.slice(0, at) as TopicId,
    id: id.slice(at + SHOWN_SEPARATOR.length) as TopicId,
  };
}

/** Sorts after any order key a map makes: those are letters and digits, and `~` comes after both. */
const AFTER_OWN = '~';

/**
 * The map as shown: `doc`, with each expansion's map grafted under the topic
 * it is for. `folds` are shown topics folded or unfolded HERE - a view's
 * choice, not an edit, since the other map is not this one's to change.
 * With nothing shown, `doc` itself.
 */
export function composeShown(
  doc: MaporaDocument,
  expansions: ReadonlyMap<TopicId, Expansion>,
  folds: ReadonlySet<string> = new Set(),
): MaporaDocument {
  if (expansions.size === 0) return doc;
  const own = new Map(doc.topics.map((topic) => [topic.id, topic]));
  const topics: Topic[] = [...doc.topics];
  const relations: Relation[] = [...(doc.relations ?? [])];
  const tags: Record<string, unknown> = { ...doc.tags };
  const markers: Record<string, unknown> = { ...doc.legend?.markers };
  const fields: Record<string, unknown> = { ...doc.fields };
  let grafted = false;

  for (const [from, expansion] of expansions) {
    if (own.get(from)?.link?.href !== expansion.href) continue;
    grafted = true;
    const other = expansion.document;
    const id = <T extends string>(of: string): T => shownId<T>(from, of);
    for (const topic of other.topics) {
      if (topic.parent === null) continue; // the linking topic stands for it
      const composed = id<TopicId>(topic.id);
      // Its link is a path from its folder, and its picture and attachments
      // are files in it (ADR-0020): none of them can be reached from here.
      const {
        link: _link,
        image: _image,
        attachments: _attachments,
        collapsed: _collapsed,
        ...rest
      } = topic;
      const collapsed = (topic.collapsed === true) !== folds.has(composed);
      topics.push({
        ...rest,
        id: composed,
        parent: topic.parent === other.root ? from : id<TopicId>(topic.parent),
        order: (topic.parent === other.root
          ? AFTER_OWN + topic.order
          : topic.order) as Topic['order'],
        ...(topic.tags !== undefined ? { tags: topic.tags.map((t) => id(t)) } : {}),
        ...(topic.markers !== undefined
          ? { markers: topic.markers.map((m) => id(m)) }
          : {}),
        ...(topic.fields !== undefined
          ? {
              fields: Object.fromEntries(
                Object.entries(topic.fields).map(([f, v]): [string, FieldValue] => [
                  id(f),
                  v,
                ]),
              ),
            }
          : {}),
        ...(collapsed ? { collapsed: true } : {}),
      });
    }
    for (const relation of other.relations ?? []) {
      // A relation with an end at the other map's central topic has nowhere
      // to be drawn here - that topic is this one, standing in for it.
      if (relation.from === other.root || relation.to === other.root) continue;
      relations.push({
        ...relation,
        id: id<RelationId>(relation.id),
        from: id<TopicId>(relation.from),
        to: id<TopicId>(relation.to),
      });
    }
    for (const [t, tag] of Object.entries(other.tags ?? {})) tags[id(t)] = tag;
    for (const [m, entry] of Object.entries(other.legend?.markers ?? {}))
      markers[id(m)] = entry;
    for (const [f, field] of Object.entries(other.fields ?? {})) fields[id(f)] = field;
  }

  if (!grafted) return doc;
  return {
    ...doc,
    topics,
    ...(relations.length > 0 ? { relations } : {}),
    ...(Object.keys(tags).length > 0
      ? { tags: tags as NonNullable<MaporaDocument['tags']> }
      : {}),
    ...(Object.keys(markers).length > 0
      ? { legend: { ...doc.legend, markers: markers as never } }
      : {}),
    ...(Object.keys(fields).length > 0
      ? { fields: fields as NonNullable<MaporaDocument['fields']> }
      : {}),
  };
}
