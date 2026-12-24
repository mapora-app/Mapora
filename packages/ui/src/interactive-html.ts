/**
 * A map as one web page that works on its own, anywhere, offline: the map
 * drawn as the app draws it, to pan, zoom, fold and search, and a topic's
 * note on a click (the viewer, viewer/viewer.ts). The map, its pictures and
 * the viewer are all inside the one file.
 *
 * Such a file is sent to people, so it is built to be safe to open. Its
 * content security policy lets exactly one script run - the viewer, by its
 * hash - and lets the page fetch nothing: no web address in a note can make
 * the page call out. The map goes in as data, never markup, and the viewer
 * builds everything with DOM calls. What the page does not need stays out:
 * who wrote what, local paths, what other programs keep.
 */
import type { MaporaDocument, Relation, Topic } from '@mapora/core';
import { imageTypeOf } from './file-kinds.ts';
import { markdownTree, type MdNode } from './markdown.ts';

export interface InteractiveHtmlOptions {
  /** The page's title, and the heading over the map. */
  readonly title: string;
  /** The viewer's bundled script. */
  readonly script: string;
  /** The map's pictures by file name - those `picturesOf` names. */
  readonly pictures: ReadonlyMap<string, Uint8Array>;
}

/** Every picture the page shows: topics' pictures, and pictures in notes. */
export function picturesOf(doc: MaporaDocument): string[] {
  const names = new Set<string>();
  const walk = (nodes: readonly MdNode[]): void => {
    for (const node of nodes) {
      if ('text' in node) continue;
      if (node.tag === 'img' && node.asset !== undefined) names.add(node.asset);
      walk(node.children);
    }
  };
  for (const topic of doc.topics) {
    if (topic.image !== undefined) names.add(topic.image.sha256);
    if (topic.note !== undefined) walk(markdownTree(topic.note.map((r) => r.t).join('')));
  }
  return [...names];
}

const WEB = /^(https?:|mailto:)/i;

/**
 * The map as the page carries it: what is drawn and read, without who wrote
 * what (provenance), what other programs keep (ext), links into the person's
 * own files and maps, which of their files a topic is about, the rules and bindings nothing in the page runs, or
 * agents' proposals still waiting, or the record of what agents changed - which
 * holds what they deleted.
 */
export function shareable(doc: MaporaDocument): MaporaDocument {
  const topic = ({
    provenance: _p,
    ext: _e,
    attachments: _a,
    sources: _f,
    transclude: _t,
    link,
    ...rest
  }: Topic): Topic =>
    link !== undefined && WEB.test(link.href) ? { ...rest, link } : rest;
  const relation = ({ provenance: _p, ext: _e, ...rest }: Relation): Relation => rest;
  // Nor what agents proposed and nobody accepted.
  const {
    rules: _r,
    bindingRefs: _b,
    ext: _e,
    proposals: _s,
    written: _w,
    relations,
    ...rest
  } = doc;
  return {
    ...rest,
    topics: doc.topics.map(topic),
    ...(relations !== undefined ? { relations: relations.map(relation) } : {}),
  };
}

/**
 * The viewer's code, as the text of a `<script>`: nothing in it can end the
 * element early. A `</script` would end it; a `<!--` changes how the browser
 * reads what follows (the Markdown parser's pattern for an HTML comment holds
 * one). Both can only be inside a string, a template or a pattern - a
 * minifier never writes `<!--` as code, which a classic script reads as a
 * comment - and in all three `<\/` means `</` and `\x3C` means `<`.
 */
export function inlineScript(code: string): string {
  return code.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '\\x3C!--');
}

/** Data for a `<script type="application/json">`: no `<`, so no tag can start in it. */
export function inlineJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

async function sha256Base64(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return base64(new Uint8Array(digest));
}

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export async function interactiveHtml(
  doc: MaporaDocument,
  options: InteractiveHtmlOptions,
): Promise<string> {
  const pictures: Record<string, string> = {};
  for (const name of picturesOf(doc)) {
    const bytes = options.pictures.get(name);
    // Only what really is a picture goes in as one, whatever it was called.
    const type = bytes === undefined ? undefined : imageTypeOf(bytes);
    if (bytes !== undefined && type !== undefined)
      pictures[name] = `data:${type};base64,${base64(bytes)}`;
  }
  const script = inlineScript(options.script);
  const style = STYLE;
  const policy = [
    "default-src 'none'",
    `script-src 'sha256-${await sha256Base64(script)}'`,
    `style-src 'sha256-${await sha256Base64(style)}'`,
    'img-src data:',
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
  const data = inlineJson({ title: options.title, document: shareable(doc), pictures });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Mapora">
<title>${escapeHtml(options.title)}</title>
<style>${style}</style>
</head>
<body>
<script type="application/json" id="mapora-map">${data}</script>
<script>${script}</script>
</body>
</html>
`;
}

const STYLE = `
:root { color-scheme: light dark; --bg: #f7f7f5; --panel: #ffffff; --ink: #1d1d1f; --muted: #6b6b70; --line: #dcdcdf; --accent: #2f6fde; }
@media (prefers-color-scheme: dark) { :root { --bg: #1b1c1f; --panel: #25262a; --ink: #ececee; --muted: #a0a0a8; --line: #3a3b40; --accent: #7aa7ff; } }
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; }
body { display: flex; flex-direction: column; background: var(--bg); color: var(--ink); font: 14px/1.45 system-ui, "Segoe UI", sans-serif; }
header { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--line); background: var(--panel); }
header h1 { flex: 1; margin: 0; font-size: 15px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
header input { width: min(240px, 40vw); padding: 5px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--ink); font: inherit; }
button { padding: 5px 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg); color: var(--ink); font: inherit; cursor: pointer; }
button:hover { border-color: var(--accent); }
main { position: relative; flex: 1; min-height: 0; }
canvas { display: block; width: 100%; height: 100%; touch-action: none; cursor: grab; outline: none; }
canvas:active { cursor: grabbing; }
aside { position: absolute; top: 12px; right: 12px; bottom: 12px; width: min(380px, calc(100% - 24px)); overflow: auto; padding: 14px 16px; border: 1px solid var(--line); border-radius: 10px; background: var(--panel); box-shadow: 0 6px 24px rgb(0 0 0 / 0.12); }
aside[hidden] { display: none; }
aside h2 { margin: 0 28px 6px 0; font-size: 17px; }
aside .close { position: absolute; top: 10px; right: 10px; padding: 2px 8px; }
aside .task, aside .empty { color: var(--muted); margin: 0 0 8px; }
aside a { color: var(--accent); word-break: break-all; }
.note img { max-width: 100%; height: auto; border-radius: 4px; }
.note pre { overflow: auto; padding: 8px; border-radius: 6px; background: var(--bg); }
.note code { font: 12.5px ui-monospace, Consolas, monospace; }
.note blockquote { margin: 0; padding-left: 10px; border-left: 3px solid var(--line); color: var(--muted); }
.note table { border-collapse: collapse; }
.note th, .note td { padding: 3px 8px; border: 1px solid var(--line); }
.note .missing, .note .file { color: var(--muted); }
`;
