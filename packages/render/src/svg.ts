/**
 * A drawing surface that writes SVG instead of pixels - for printing and for
 * saving as PDF, where a picture of the screen would blur when zoomed and
 * lose its text.
 *
 * It records the same calls the canvas gets, so a printed map is the map as
 * drawn, not a second renderer that drifts from the first. Text stays text:
 * the browser shapes it - Serbian, Arabic, mixed runs - exactly as it does on
 * the canvas, and a PDF made from it can be searched and copied from.
 *
 * Nothing a map holds reaches the SVG unescaped: topic text, tag labels and
 * colours are all user data, and this markup goes into the page.
 */
import type { MaporaDocument, TopicId } from '@mapora/core';
import type { Layout } from '@mapora/layout';
import type { DrawContext, TextAlign, TextBaseline } from './context.ts';
import { drawMap, LIGHT_THEME, type DrawOptions, type Theme } from './draw.ts';
import { indexOf } from './spatial.ts';
import type { TextDirection } from './text.ts';

type Matrix = readonly [number, number, number, number, number, number];

interface State {
  matrix: Matrix;
  fillStyle: string | object;
  strokeStyle: string | object;
  lineWidth: number;
  font: string;
  textAlign: TextAlign;
  textBaseline: TextBaseline;
  direction: TextDirection | 'inherit';
  globalAlpha: number;
  dash: readonly number[];
}

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** A picture as a printout carries it: its bytes, inline. Hand these to `mapToSvg`'s `imageOf`. */
export interface PrintedImage {
  readonly href: string;
}

/** Base64 has no quote, angle bracket or ampersand to escape - which this checks, all of it. */
const PICTURE_DATA_URL = /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]*={0,2}$/;

/** Escaped for an attribute's value or an element's text. */
export function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Short, but exact enough at print resolution. */
function n(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/**
 * Only what this renderer assigns: a colour by hex, rgb()/rgba() or name.
 * Anything else - a gradient object, or text that would break out of the
 * attribute - becomes `none` rather than markup.
 */
function paint(style: string | object): string {
  if (typeof style !== 'string') return 'none';
  return /^(#[0-9a-fA-F]{3,8}|rgba?\([0-9.,%\s/]+\)|[a-zA-Z]+)$/.test(style)
    ? style
    : 'none';
}

const ANCHOR: Record<TextAlign, string> = {
  left: 'start',
  start: 'start',
  center: 'middle',
  right: 'end',
  end: 'end',
};

// The canvas's baselines, by SVG's names for the same line.
const BASELINE: Record<TextBaseline, string> = {
  top: 'text-before-edge',
  hanging: 'hanging',
  middle: 'central',
  alphabetic: 'alphabetic',
  ideographic: 'ideographic',
  bottom: 'text-after-edge',
};

export class SvgContext implements DrawContext {
  readonly #parts: string[] = [];
  readonly #stack: State[] = [];
  #state: State = {
    matrix: IDENTITY,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '10px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    direction: 'inherit',
    globalAlpha: 1,
    dash: [],
  };
  /** The current path, already in device coordinates - as a canvas keeps it. */
  #path = '';

  get fillStyle(): string | object {
    return this.#state.fillStyle;
  }
  set fillStyle(value: string | object) {
    this.#state.fillStyle = value;
  }
  get strokeStyle(): string | object {
    return this.#state.strokeStyle;
  }
  set strokeStyle(value: string | object) {
    this.#state.strokeStyle = value;
  }
  get lineWidth(): number {
    return this.#state.lineWidth;
  }
  set lineWidth(value: number) {
    this.#state.lineWidth = value;
  }
  get font(): string {
    return this.#state.font;
  }
  set font(value: string) {
    this.#state.font = value;
  }
  get textAlign(): TextAlign {
    return this.#state.textAlign;
  }
  set textAlign(value: TextAlign) {
    this.#state.textAlign = value;
  }
  get textBaseline(): TextBaseline {
    return this.#state.textBaseline;
  }
  set textBaseline(value: TextBaseline) {
    this.#state.textBaseline = value;
  }
  get direction(): TextDirection | 'inherit' {
    return this.#state.direction;
  }
  set direction(value: TextDirection | 'inherit') {
    this.#state.direction = value;
  }
  get globalAlpha(): number {
    return this.#state.globalAlpha;
  }
  set globalAlpha(value: number) {
    this.#state.globalAlpha = value;
  }

  save(): void {
    this.#stack.push({ ...this.#state });
  }

  restore(): void {
    const state = this.#stack.pop();
    if (state !== undefined) this.#state = state;
  }

  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
    this.#state.matrix = [a, b, c, d, e, f];
  }

  setLineDash(segments: number[]): void {
    this.#state.dash = [...segments];
  }

  /** Paper starts blank; the background the renderer fills is drawn like anything else. */
  clearRect(): void {}

  beginPath(): void {
    this.#path = '';
  }

  closePath(): void {
    this.#path += 'Z';
  }

  moveTo(x: number, y: number): void {
    this.#path += `M${this.#point(x, y)}`;
  }

  lineTo(x: number, y: number): void {
    this.#path += `L${this.#point(x, y)}`;
  }

  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
    this.#path += `Q${this.#point(cpx, cpy)} ${this.#point(x, y)}`;
  }

  fill(): void {
    if (this.#path === '') return;
    this.#parts.push(
      `<path d="${this.#path}" fill="${paint(this.#state.fillStyle)}"${this.#alpha()}/>`,
    );
  }

  stroke(): void {
    if (this.#path === '') return;
    // A canvas scales the pen with the transform; the path is already in
    // device units, so the pen is scaled here.
    const k = this.#scale();
    const dash =
      this.#state.dash.length === 0
        ? ''
        : ` stroke-dasharray="${this.#state.dash.map((d) => n(d * k)).join(' ')}"`;
    this.#parts.push(
      `<path d="${this.#path}" fill="none" stroke="${paint(this.#state.strokeStyle)}" stroke-width="${n(this.#state.lineWidth * k)}"${dash}${this.#alpha()}/>`,
    );
  }

  fillText(text: string, x: number, y: number): void {
    if (text === '') return;
    const [a, b, c, d, e, f] = this.#state.matrix;
    const direction =
      this.#state.direction === 'inherit' ? '' : ` direction="${this.#state.direction}"`;
    this.#parts.push(
      `<text transform="matrix(${[a, b, c, d, e, f].map(n).join(' ')})" x="${n(x)}" y="${n(y)}"` +
        ` style="font: ${escapeXml(this.#state.font)}; white-space: pre"` +
        ` text-anchor="${ANCHOR[this.#state.textAlign]}"` +
        ` dominant-baseline="${BASELINE[this.#state.textBaseline]}"${direction}` +
        ` fill="${paint(this.#state.fillStyle)}"${this.#alpha()}>${escapeXml(text)}</text>`,
    );
  }

  /**
   * A picture, as `<image>`. Only a picture handed over as a `data:` URL of a
   * picture type is drawn - `{ href }`, see `PrintedImage` - and so the sheet
   * fetches nothing and runs nothing; anything else is drawn as nothing.
   */
  drawImage(image: object, x: number, y: number, width: number, height: number): void {
    const href = (image as Partial<PrintedImage>).href;
    if (typeof href !== 'string' || !PICTURE_DATA_URL.test(href)) return;
    const [a, b, c, d, e, f] = this.#state.matrix;
    this.#parts.push(
      `<image transform="matrix(${[a, b, c, d, e, f].map(n).join(' ')})" x="${n(x)}" y="${n(y)}"` +
        ` width="${n(width)}" height="${n(height)}" preserveAspectRatio="none"` +
        ` href="${href}"${this.#alpha()}/>`,
    );
  }

  /** The drawing as a whole SVG document, `width` by `height` device units. */
  toSvg(width: number, height: number): string {
    return (
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(width)} ${n(height)}"` +
      ` width="${n(width)}" height="${n(height)}">${this.#parts.join('')}</svg>`
    );
  }

  #point(x: number, y: number): string {
    const [a, b, c, d, e, f] = this.#state.matrix;
    return `${n(a * x + c * y + e)} ${n(b * x + d * y + f)}`;
  }

  #scale(): number {
    const [a, b, c, d] = this.#state.matrix;
    return Math.sqrt(Math.abs(a * d - b * c));
  }

  #alpha(): string {
    return this.#state.globalAlpha === 1
      ? ''
      : ` opacity="${n(this.#state.globalAlpha)}"`;
  }
}

/** The light theme on white: paper is white, and a tinted page wastes toner. */
export const PRINT_THEME: Theme = { ...LIGHT_THEME, background: '#ffffff' };

/** Room around the map, in world units - enough for a relation's bow past the last topic. */
const PRINT_MARGIN = 100;

export interface PrintedMap {
  readonly svg: string;
  /** Its size in world units - which is CSS pixels at actual size. */
  readonly width: number;
  readonly height: number;
}

/**
 * The whole map at actual size: every topic the layout placed, at full
 * detail, none culled, nothing selected. `options` as for the screen - the
 * same measurer above all, or the boxes will not hold their lines.
 */
export function mapToSvg(
  layout: Layout,
  document: MaporaDocument,
  options: Omit<DrawOptions, 'marginPx' | 'selected'> = {},
  labels?: ReadonlyMap<TopicId, string>,
): PrintedMap {
  const { minX, minY, maxX, maxY } = layout.bounds;
  const width = Math.max(1, maxX - minX) + PRINT_MARGIN * 2;
  const height = Math.max(1, maxY - minY) + PRINT_MARGIN * 2;
  const context = new SvgContext();
  drawMap(
    context,
    layout,
    indexOf(layout),
    {
      centreX: (minX + maxX) / 2,
      centreY: (minY + maxY) / 2,
      scale: 1,
      width,
      height,
      dpr: 1,
    },
    document,
    { theme: PRINT_THEME, ...options, marginPx: PRINT_MARGIN },
    labels,
  );
  return { svg: context.toSvg(width, height), width, height };
}
