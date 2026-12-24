/**
 * A topic among its siblings: moving it up or down the list from the keys,
 * and where the selection goes once it is deleted. Tree rules, not geometry,
 * so they hold in every layout - and they are pure, so they are tested
 * without a canvas.
 */
import type { MaporaDocument, Operation, Topic, TopicId } from '@mapora/core';

/** `parent`'s children, in their order. */
function childrenOf(document: MaporaDocument, parent: TopicId): Topic[] {
  return document.topics
    .filter((t) => t.parent === parent)
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
}

/**
 * Alt+Up (-1) or Alt+Down (+1): one place earlier or later among its
 * siblings. Nothing at either end of the list, and nothing for the root,
 * which has none.
 */
export function shiftAmongSiblings(
  document: MaporaDocument,
  id: TopicId,
  delta: -1 | 1,
): Operation[] {
  const topic = document.topics.find((t) => t.id === id);
  if (topic === undefined || topic.parent === null) return [];
  const siblings = childrenOf(document, topic.parent);
  const to = siblings.findIndex((t) => t.id === id) + delta;
  if (to < 0 || to >= siblings.length) return [];
  // `moveTopic` counts its index with the moving topic taken out, and in that
  // list the slot one place along is exactly `to`.
  return [{ op: 'moveTopic', id, parent: topic.parent, index: to }];
}

/**
 * Who is selected once `id` is deleted: the sibling after it, else the one
 * before, else its parent. Never nothing - with nothing selected the keys do
 * nothing, and Delete, Delete could not clear a list.
 */
export function selectionAfterDelete(
  document: MaporaDocument,
  id: TopicId,
): TopicId | undefined {
  const topic = document.topics.find((t) => t.id === id);
  if (topic === undefined || topic.parent === null) return undefined;
  const siblings = childrenOf(document, topic.parent);
  const at = siblings.findIndex((t) => t.id === id);
  return (siblings[at + 1] ?? siblings[at - 1])?.id ?? topic.parent;
}
