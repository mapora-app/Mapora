/**
 * The interactive map an HTML export opens: the map drawn by the app's own
 * layout and renderer, read only - pan, zoom, fold and unfold, a topic's
 * note on a click, search. Bundled on its own (see scripts/viewer-plugin.ts)
 * and inlined into each exported file, which then needs nothing else.
 *
 * It reads the map from a `<script type="application/json">` in its page
 * and builds everything with DOM calls; a note goes through the same safe
 * renderer the app uses. The page's content security policy lets this
 * script run and nothing else, and fetch nothing at all.
 */
import {
  revealInvisible,
  type MaporaDocument,
  type TopicId,
  type TopicImage,
} from '@mapora/core';
import {
  DARK_THEME,
  LIGHT_THEME,
  collapseBadgeOf,
  createViewport,
  decoratedMeasure,
  drawMap,
  fitTo,
  indexOf,
  pan,
  resize,
  screenToWorld,
  zoomAt,
  type Viewport,
} from '@mapora/render';
import type { Layout } from '@mapora/layout';
import { DEFAULT_LAYOUT, LAYOUTS } from '../layouts.ts';
import { buildMarkdown } from '../markdown-dom.ts';
import { markdownTree } from '../markdown.ts';
import { findTopics } from '../find.ts';
import { canvasTextMeasurer } from '../measure.ts';
import { todayLocal } from '../today.ts';

interface Exported {
  readonly title: string;
  readonly document: MaporaDocument;
  /** Pictures by file name, as `data:` URLs. */
  readonly pictures: Readonly<Record<string, string>>;
}

const data = JSON.parse(
  document.getElementById('mapora-map')!.textContent ?? '{}',
) as Exported;
const source = data.document;
const dark = matchMedia('(prefers-color-scheme: dark)');
const theme = () => (dark.matches ? DARK_THEME : LIGHT_THEME);
const text = canvasTextMeasurer(LIGHT_THEME.fontFamily);
const today = todayLocal();
const measure = decoratedMeasure(text, () => ({
  ...(source.fields !== undefined ? { fields: source.fields } : {}),
  today,
}));
const plain = (id: TopicId) =>
  revealInvisible(
    source.topics
      .find((t) => t.id === id)
      ?.text.map((r) => r.t)
      .join('') ?? '',
  );

// ---- the page ----

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  textContent?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className !== undefined) element.className = className;
  if (textContent !== undefined) element.textContent = textContent;
  return element;
}

const header = el('header');
const title = el('h1', undefined, data.title);
const search = el('input');
search.type = 'search';
search.placeholder = 'Find…';
search.setAttribute('aria-label', 'Find a topic');
const fitButton = el('button', undefined, 'Fit');
const unfoldButton = el('button', undefined, 'Unfold all');
const foldButton = el('button', undefined, 'Fold all');
header.append(title, search, fitButton, unfoldButton, foldButton);
const canvas = el('canvas');
canvas.tabIndex = 0;
canvas.setAttribute(
  'aria-label',
  'The map. Drag to move, wheel to zoom, click a topic for its note.',
);
const panel = el('aside');
panel.hidden = true;
const main = el('main');
main.append(canvas, panel);
document.body.append(header, main);

// ---- state ----

const folded = new Set<TopicId>(
  source.topics.filter((t) => t.collapsed === true).map((t) => t.id),
);
let layout: Layout;
let index: ReturnType<typeof indexOf>;
let viewport: Viewport = createViewport(1, 1, window.devicePixelRatio || 1);
let selected: TopicId | undefined;
let matches: TopicId[] = [];
const pictures = new Map<string, ImageBitmap | 'loading' | 'missing'>();
const context = canvas.getContext('2d')!;

function shown(): MaporaDocument {
  return {
    ...source,
    topics: source.topics.map((t) => {
      const fold = folded.has(t.id);
      if (fold === (t.collapsed === true)) return t;
      const { collapsed: _c, ...rest } = t;
      return fold ? { ...rest, collapsed: true } : rest;
    }),
  };
}

let doc = shown();
function relayout(): void {
  doc = shown();
  layout = LAYOUTS[DEFAULT_LAYOUT](doc, measure);
  index = indexOf(layout);
}

function imageOf(image: TopicImage): object | 'missing' | undefined {
  const known = pictures.get(image.sha256);
  if (known === 'missing' || (known !== undefined && known !== 'loading')) return known;
  if (known === undefined) {
    pictures.set(image.sha256, 'loading');
    const url = data.pictures[image.sha256];
    if (url === undefined) {
      pictures.set(image.sha256, 'missing');
    } else {
      const img = new Image();
      img.src = url;
      void img
        .decode()
        .then(() => createImageBitmap(img))
        .then((bitmap) => pictures.set(image.sha256, bitmap))
        .catch(() => pictures.set(image.sha256, 'missing'))
        .then(draw);
    }
  }
  return undefined;
}

function draw(): void {
  drawMap(context, layout, index, viewport, doc, {
    theme: theme(),
    text,
    today,
    imageOf,
    selected: new Set(selected === undefined ? [] : [selected]),
    ...(matches.length > 0 ? { highlighted: new Set(matches) } : {}),
  });
}

/**
 * How much of the canvas's right side the note covers. None on a narrow
 * screen, where the note lies over nearly all of it: the map stays whole
 * under it, to see again when the note closes.
 */
function covered(): number {
  if (panel.hidden) return 0;
  const width = canvas.getBoundingClientRect().right - panel.getBoundingClientRect().left;
  return width > viewport.width * 0.6 ? 0 : Math.max(0, width);
}

/** The whole map, in what the note leaves in view. */
function fit(): void {
  const side = covered();
  const fitted = fitTo(
    { ...viewport, width: Math.max(1, viewport.width - side) },
    layout.bounds,
  );
  viewport = {
    ...fitted,
    width: viewport.width,
    centreX: fitted.centreX + side / 2 / fitted.scale,
  };
  draw();
}

function sizeCanvas(): void {
  const box = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.max(1, Math.round(box.width * dpr));
  canvas.height = Math.max(1, Math.round(box.height * dpr));
  viewport = resize(viewport, box.width, box.height, dpr);
}

// ---- the note panel ----

function showNote(id: TopicId | undefined): void {
  selected = id;
  const topic = id === undefined ? undefined : source.topics.find((t) => t.id === id);
  panel.hidden = topic === undefined;
  if (topic === undefined) {
    draw();
    return;
  }
  const close = el('button', 'close', '✕');
  close.setAttribute('aria-label', 'Close');
  close.addEventListener('click', () => showNote(undefined));
  const parts: Node[] = [close, el('h2', undefined, plain(topic.id) || 'Untitled')];
  const task = topic.task;
  if (task !== undefined) {
    const line = [
      task.start === undefined ? '' : `Start ${task.start}`,
      task.due === undefined ? '' : `Due ${task.due}`,
      task.progress === undefined ? '' : `${task.progress}% done`,
    ].filter((p) => p !== '');
    if (line.length > 0) parts.push(el('p', 'task', line.join(' · ')));
  }
  const href = topic.link?.href;
  if (href !== undefined && /^(https?:|mailto:)/i.test(href)) {
    const a = el('a', undefined, href);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    const p = el('p', 'link');
    p.append(a);
    parts.push(p);
  }
  const note = (topic.note ?? []).map((r) => r.t).join('');
  const body = el('div', 'note');
  body.append(
    ...buildMarkdown(markdownTree(note), {
      picture: (sha256, alt) => {
        const url = data.pictures[sha256];
        if (url === undefined) return el('span', 'missing', `🖼 ${alt || 'picture'}`);
        const img = el('img');
        img.src = url;
        img.alt = alt;
        return img;
      },
      file: (_sha256, label) => {
        // The file itself is not in the page: its name, said as a name.
        const span = el('span', 'file', '📎 ');
        span.append(...label);
        return span;
      },
    }),
  );
  if (note.trim() === '') body.append(el('p', 'empty', 'No note.'));
  parts.push(body);
  panel.replaceChildren(...parts);
  draw();
}

// ---- moving about ----

let dragging: { x: number; y: number; moved: boolean } | undefined;
canvas.addEventListener('pointerdown', (event) => {
  canvas.setPointerCapture(event.pointerId);
  dragging = { x: event.clientX, y: event.clientY, moved: false };
});
canvas.addEventListener('pointermove', (event) => {
  if (dragging === undefined) return;
  const dx = event.clientX - dragging.x;
  const dy = event.clientY - dragging.y;
  if (!dragging.moved && Math.hypot(dx, dy) < 4) return;
  dragging = { x: event.clientX, y: event.clientY, moved: true };
  viewport = pan(viewport, dx, dy);
  draw();
});
canvas.addEventListener('pointerup', (event) => {
  const was = dragging;
  dragging = undefined;
  if (was === undefined || was.moved) return;
  const box = canvas.getBoundingClientRect();
  const world = screenToWorld(viewport, {
    x: event.clientX - box.left,
    y: event.clientY - box.top,
  });
  // A fold badge folds and unfolds; a topic shows its note.
  for (const [id] of layout.hidden) {
    const node = layout.nodes.get(id);
    if (node === undefined) continue;
    const badge = collapseBadgeOf(node, layout.flow);
    if (Math.hypot(world.x - badge.x, world.y - badge.y) <= badge.r + 2) {
      toggle(id);
      return;
    }
  }
  showNote(index.hitTest(world));
});
canvas.addEventListener('dblclick', (event) => {
  const box = canvas.getBoundingClientRect();
  const hit = index.hitTest(
    screenToWorld(viewport, { x: event.clientX - box.left, y: event.clientY - box.top }),
  );
  if (hit !== undefined && source.topics.some((t) => t.parent === hit)) toggle(hit);
});
canvas.addEventListener(
  'wheel',
  (event) => {
    event.preventDefault();
    const box = canvas.getBoundingClientRect();
    viewport = zoomAt(
      viewport,
      { x: event.clientX - box.left, y: event.clientY - box.top },
      Math.exp(-event.deltaY * 0.0015),
    );
    draw();
  },
  { passive: false },
);
window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') return showNote(undefined);
  // Typed into the search box, these are letters.
  if (event.target === search || event.ctrlKey || event.metaKey || event.altKey) return;
  const centre = { x: viewport.width / 2, y: viewport.height / 2 };
  if (event.key === '+' || event.key === '=') viewport = zoomAt(viewport, centre, 1.25);
  else if (event.key === '-') viewport = zoomAt(viewport, centre, 0.8);
  else if (event.key === '0') return fit();
  else return;
  draw();
});

function toggle(id: TopicId): void {
  if (folded.has(id)) folded.delete(id);
  else folded.add(id);
  relayout();
  draw();
}

fitButton.addEventListener('click', fit);
unfoldButton.addEventListener('click', () => {
  folded.clear();
  relayout();
  fit();
});
foldButton.addEventListener('click', () => {
  for (const t of source.topics)
    if (t.parent === source.root && source.topics.some((c) => c.parent === t.id))
      folded.add(t.id);
  relayout();
  fit();
});

// Find, as the app finds: every topic whose name or note says it, ringed;
// Enter goes to the next in reading order, Shift+Enter to the one before.
let current = -1;
search.addEventListener('input', () => {
  matches = findTopics(source, search.value).map((m) => m.id);
  current = -1;
  draw();
});
search.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || matches.length === 0) return;
  current = (current + (event.shiftKey ? matches.length - 1 : 1)) % matches.length;
  const id = matches[current]!;
  // Unfold what hides it.
  for (
    let p = source.topics.find((t) => t.id === id)?.parent ?? null;
    p !== null;
    p = source.topics.find((t) => t.id === p)?.parent ?? null
  ) {
    folded.delete(p);
  }
  relayout();
  showNote(id);
  // Readable, and in the middle of what the note leaves in view.
  const node = layout.nodes.get(id);
  if (node === undefined) return;
  const scale = Math.max(viewport.scale, 1);
  viewport = {
    ...viewport,
    scale,
    centreX: node.x + covered() / 2 / scale,
    centreY: node.y,
  };
  draw();
});

new ResizeObserver(() => {
  sizeCanvas();
  draw();
}).observe(canvas);
dark.addEventListener('change', draw);

relayout();
sizeCanvas();
fit();
