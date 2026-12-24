/**
 * A note's rendered elements, from the safe tree `markdownTree` made. DOM
 * calls only, never `innerHTML`; a link opens in a new window and tells the
 * page it leads to nothing about this one.
 *
 * The map's own files - a picture, a file - are drawn by whoever has the map
 * open (`NoteFiles`): only it can read them. Without one, they are named, not
 * shown - a linked map's files are in its own folder.
 */
import { revealInvisible } from '@mapora/core';
import type { MdNode } from './markdown.ts';

export interface NoteFiles {
  /** The picture named `sha256`, as an element. */
  picture(sha256: string, alt: string): HTMLElement;
  /** The file named `sha256`, labelled by `label`, offered to save. */
  file(sha256: string, label: readonly Node[]): HTMLElement;
}

/**
 * Where a link really goes, as a person reads an address: the host of a web
 * link, the address of a mail link - or nothing to add when the link's own
 * words already say it. A link reading "bank.com" that leads elsewhere is
 * the oldest trick there is.
 */
export function destinationOf(href: string, words: string): string | undefined {
  let shown: string;
  try {
    const url = new URL(href);
    shown = url.protocol === 'mailto:' ? url.pathname : url.host;
  } catch {
    return undefined;
  }
  if (shown === '' || words.toLowerCase().includes(shown.toLowerCase())) return undefined;
  return shown;
}

export function buildMarkdown(nodes: readonly MdNode[], files?: NoteFiles): Node[] {
  return nodes.map((node) => {
    // What does not show, written out: the person sees what an agent would read.
    if ('text' in node) return document.createTextNode(revealInvisible(node.text));
    if (node.tag === 'checkbox') {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = node.checked === true;
      box.disabled = true;
      return box;
    }
    if (node.tag === 'img') {
      if (files !== undefined && node.asset !== undefined)
        return files.picture(node.asset, node.alt ?? '');
      return document.createTextNode(`🖼 ${node.alt || 'picture'}`);
    }
    if (node.tag === 'file') {
      const label = buildMarkdown(node.children, files);
      if (files !== undefined && node.asset !== undefined)
        return files.file(node.asset, label);
      const span = document.createElement('span');
      span.append('📎 ', ...label);
      return span;
    }
    const element = document.createElement(node.tag);
    if (node.tag === 'a' && node.href !== undefined) {
      const a = element as HTMLAnchorElement;
      a.href = node.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.title = node.href;
    }
    if (node.tag === 'ol' && node.start !== undefined) {
      (element as HTMLOListElement).start = node.start;
    }
    element.append(...buildMarkdown(node.children, files));
    if (node.tag === 'a' && node.href !== undefined) {
      const goes = destinationOf(node.href, element.textContent ?? '');
      if (goes !== undefined) {
        const host = document.createElement('span');
        host.className = 'link-host';
        host.textContent = ` (${goes})`;
        const both = document.createDocumentFragment();
        both.append(element, host);
        return both;
      }
    }
    return element;
  });
}
