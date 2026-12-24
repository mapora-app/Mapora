/**
 * The drawing surface, described by the smallest structural interface the
 * renderer uses. A real `CanvasRenderingContext2D` satisfies it, and so does a
 * recording fake - which is how drawing is tested without a browser.
 *
 * In a module of its own so that `markers.ts` can draw on one without
 * importing `draw.ts`, which imports it.
 */
import type { TextDirection } from './text.ts';

export type TextAlign = 'left' | 'center' | 'right' | 'start' | 'end';
export type TextBaseline =
  'top' | 'hanging' | 'middle' | 'alphabetic' | 'ideographic' | 'bottom';

/** The subset of a 2D context this renderer needs, and nothing more. */
export interface DrawContext {
  save(): void;
  restore(): void;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clearRect(x: number, y: number, width: number, height: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
  fill(): void;
  stroke(): void;
  fillText(text: string, x: number, y: number): void;
  /**
   * `string | object`, not `string`.
   *
   * A real `CanvasRenderingContext2D` types these as
   * `string | CanvasGradient | CanvasPattern`, and this package has no DOM lib
   * to name those with. Widening to `string | object` is what lets a real
   * context satisfy the interface while a test fake stays a plain class. This
   * renderer only ever assigns strings.
   */
  fillStyle: string | object;
  strokeStyle: string | object;
  lineWidth: number;
  font: string;
  textAlign: TextAlign;
  textBaseline: TextBaseline;
  /**
   * Set per string from the text itself - see `text.ts`. Left at `inherit`,
   * every label would take the page's LTR base direction, and an all-RTL label
   * would put its closing punctuation on the wrong end.
   */
  direction: TextDirection | 'inherit';
  globalAlpha: number;
  /** Dashes for the next strokes; `[]` for solid. Optional, so a test fake need not have it. */
  setLineDash?(segments: number[]): void;
  /**
   * A picture, scaled into the rectangle. `object` for the reason the styles
   * are: this package has no DOM lib to name an ImageBitmap with. Optional:
   * without it, a picture is drawn as its frame.
   */
  drawImage?(image: object, x: number, y: number, width: number, height: number): void;
}
