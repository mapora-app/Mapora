/**
 * A map as an outline other tools read: Markdown, and OPML - what
 * outliners, note apps and other mind mappers import. Exported whole: folded
 * branches too, since a fold is how the map is looked at, not what is in it.
 *
 * Lossy, and meant to be: an outline has no relations, markers, styles or
 * files. What it carries is the tree, the names, the notes, which topics are
 * tasks and whether they are done, and where a topic links to.
 */
import { linkKind, type MaporaDocument, type Topic, type TopicId } from '@mapora/core';

function childrenOf(doc: MaporaDocument): Map<TopicId, Topic[]> {
  const children = new Map<TopicId, Topic[]>();
  for (const topic of doc.topics) {
    if (topic.parent === null) continue;
    const list = children.get(topic.parent);
    if (list === undefined) children.set(topic.parent, [topic]);
    else list.push(topic);
  }
  for (const list of children.values()) {
    list.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  }
  return children;
}

const plain = (topic: Topic) => topic.text.map((run) => run.t).join('');
const noteOf = (topic: Topic) =>
  (topic.note ?? [])
    .map((run) => run.t)
    .join('')
    .trim();

/** Text that stays text in Markdown: what would start emphasis, a link, code or HTML, escaped. */
function mdEscape(text: string): string {
  return text.replace(/[\\`*_[\]<>]/g, (c) => `\\${c}`).replace(/[\r\n]+/g, ' ');
}

/** `- [ ]`, `- [x]` or `-`: a task says whether it is done. */
function bullet(topic: Topic): string {
  if (topic.type !== 'task') return '-';
  return topic.task?.progress === 100 ? '- [x]' : '- [ ]';
}

/** The name, linked when the topic leads to a web or mail address. */
function mdName(topic: Topic): string {
  const name = mdEscape(plain(topic)) || 'Untitled';
  const href = topic.link?.href;
  if (href === undefined) return name;
  const kind = linkKind(href);
  return kind === 'web' || kind === 'mail'
    ? `[${name}](<${href.replace(/[<>]/g, '')}>)`
    : name;
}

/** The map as Markdown: the central topic a heading, the rest a nested list, notes under their topics. */
export function toMarkdown(doc: MaporaDocument): string {
  const children = childrenOf(doc);
  const root = doc.topics.find((t) => t.id === doc.root);
  if (root === undefined) return '';
  const lines: string[] = [`# ${mdName(root)}`];
  const rootNote = noteOf(root);
  if (rootNote !== '') lines.push('', rootNote);
  if ((children.get(root.id) ?? []).length > 0) lines.push('');
  const walk = (topic: Topic, depth: number) => {
    const indent = '  '.repeat(depth);
    lines.push(`${indent}${bullet(topic)} ${mdName(topic)}`);
    const note = noteOf(topic);
    // A note is the item's own paragraph: indented to sit inside it.
    if (note !== '') {
      lines.push('');
      for (const line of note.split(/\r\n|\r|\n/))
        lines.push(line === '' ? '' : `${indent}  ${line}`);
      lines.push('');
    }
    for (const child of children.get(topic.id) ?? []) walk(child, depth + 1);
  };
  for (const child of children.get(root.id) ?? []) walk(child, 0);
  return `${lines
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd()}\n`;
}

/** Escaped for an XML attribute: line breaks kept as character references, as OPML notes need. */
function xmlAttr(text: string): string {
  return (
    text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/\r\n|\r|\n/g, '&#10;')
      // Characters XML 1.0 cannot carry at all.
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
  );
}

/** The map as OPML 2.0: one `outline` a topic, its note in `_note`, a done task's `_status`. */
export function toOpml(doc: MaporaDocument): string {
  const children = childrenOf(doc);
  const root = doc.topics.find((t) => t.id === doc.root);
  if (root === undefined) return '';
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    `  <head><title>${xmlAttr(plain(root) || 'Untitled')}</title></head>`,
    '  <body>',
  ];
  const walk = (topic: Topic, depth: number) => {
    const indent = '  '.repeat(depth + 2);
    const attrs = [`text="${xmlAttr(plain(topic) || 'Untitled')}"`];
    const note = noteOf(topic);
    if (note !== '') attrs.push(`_note="${xmlAttr(note)}"`);
    if (topic.type === 'task')
      attrs.push(`_status="${topic.task?.progress === 100 ? 'checked' : 'unchecked'}"`);
    const kind = topic.link === undefined ? undefined : linkKind(topic.link.href);
    if (kind === 'web' || kind === 'mail')
      attrs.push(`type="link" url="${xmlAttr(topic.link!.href)}"`);
    const kids = children.get(topic.id) ?? [];
    if (kids.length === 0) {
      lines.push(`${indent}<outline ${attrs.join(' ')}/>`);
      return;
    }
    lines.push(`${indent}<outline ${attrs.join(' ')}>`);
    for (const child of kids) walk(child, depth + 1);
    lines.push(`${indent}</outline>`);
  };
  walk(root, 0);
  lines.push('  </body>', '</opml>');
  return `${lines.join('\n')}\n`;
}
