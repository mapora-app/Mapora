/**
 * Label text: where its lines break, how wide they are, and the box that holds
 * them. See ADR-0018.
 *
 * ONE line breaker serves both sides. The layout sizes a box from
 * `TextMeasurer.label`, and the renderer draws the lines from the same call -
 * the same cached object, so the lines drawn are, by construction, the lines
 * that were measured. Before this the layout planned wrapped lines that the
 * renderer never drew, and a long label ran 242px out of its box.
 *
 * The width of a string comes from the host (`WidthOf`): a canvas in the app,
 * which knows the real fonts, and a flat estimate in Node, which does not.
 * Everything else here is pure.
 */
import type { Size } from '@mapora/layout';

/** Width in px of `text` at `fontSize`, in whatever font the host draws with. */
/** A string's width at `fontSize` - in the bold weight when `bold`. */
export type WidthOf = (text: string, fontSize: number, bold?: boolean) => number;

/** Fixed, not derived from the box: the box grows by lines instead. */
export const LABEL_FONT_SIZE = 13.5;
export const LABEL_LINE_HEIGHT = 18;
/** Space between the text and the box edge, each side. */
export const LABEL_PAD_X = 6;
export const LABEL_PAD_Y = 7;
export const LABEL_MIN_WIDTH = 48;
export const LABEL_MAX_WIDTH = 280;
/** The widest a line may run before it wraps. */
export const LABEL_TEXT_WIDTH = LABEL_MAX_WIDTH - 2 * LABEL_PAD_X;

export interface LabelLines {
  readonly lines: readonly string[];
  /** The widest line, in px. */
  readonly width: number;
}

// 'und' rather than the host's locale, so where a label breaks does not
// depend on the language the machine happens to be set to.
const WORDS = new Intl.Segmenter('und', { granularity: 'word' });
const GRAPHEMES = new Intl.Segmenter('und', { granularity: 'grapheme' });
const OPENING = /^[\p{Ps}\p{Pi}]+$/u;

/**
 * Split a paragraph into the pieces a line may break between.
 *
 * Word boundaries come from `Intl.Segmenter`, which also finds them in text
 * written without spaces - Chinese, Japanese, Thai - from its dictionaries.
 * Spaces, commas, dashes and closing brackets stay with the word before them
 * so a line never starts with one; an opening bracket waits for the word after
 * it, so a line never ends with one.
 */
function piecesOf(paragraph: string): string[] {
  const pieces: string[] = [];
  let current = '';
  for (const { segment, isWordLike } of WORDS.segment(paragraph)) {
    const startsSomething = isWordLike === true || OPENING.test(segment);
    if (startsSomething && current !== '' && !OPENING.test(current)) {
      pieces.push(current);
      current = '';
    }
    current += segment;
  }
  if (current !== '') pieces.push(current);
  return pieces;
}

/**
 * Break `text` into lines no wider than `maxWidth`.
 *
 * Greedy: each line takes as many pieces as fit. Hard line breaks in the text
 * are kept. A word wider than a whole line is split between graphemes - never
 * inside one, so an accented letter or a family emoji stays whole - and a
 * single grapheme wider than the line is placed anyway, since nothing smaller
 * exists to place.
 *
 * Most labels fit on one line, and those cost exactly one measurement.
 */
export function breakLines(
  text: string,
  maxWidth: number,
  measure: (text: string) => number,
): LabelLines {
  const lines: string[] = [];
  let widest = 0;
  const emit = (line: string, width: number): void => {
    lines.push(line);
    if (width > widest) widest = width;
  };

  for (const paragraph of text.split(/\r\n|\r|\n/)) {
    // Trailing spaces are invisible; measured in, they would widen the box and
    // push the visible text off-centre.
    const trimmed = paragraph.trimEnd();
    const whole = measure(trimmed);
    if (whole <= maxWidth) {
      emit(trimmed, whole);
      continue;
    }

    const before = lines.length;
    let line = '';
    let lineWidth = 0;
    for (const piece of piecesOf(paragraph)) {
      const joined = line + piece;
      const joinedWidth = measure(joined.trimEnd());
      if (joinedWidth <= maxWidth) {
        line = joined;
        lineWidth = joinedWidth;
        continue;
      }

      if (line.trim() !== '') emit(line.trimEnd(), lineWidth);
      line = '';
      lineWidth = 0;

      const alone = measure(piece.trimEnd());
      if (alone <= maxWidth) {
        line = piece;
        lineWidth = alone;
        continue;
      }

      for (const { segment } of GRAPHEMES.segment(piece)) {
        const next = line + segment;
        const nextWidth = measure(next.trimEnd());
        if (nextWidth <= maxWidth || line === '') {
          line = next;
          lineWidth = nextWidth;
          continue;
        }
        emit(line.trimEnd(), lineWidth);
        line = segment;
        lineWidth = measure(segment.trimEnd());
      }
    }
    if (line.trim() !== '' || lines.length === before) emit(line.trimEnd(), lineWidth);
  }

  return { lines, width: widest };
}

/**
 * Bounded so a long editing session cannot grow it without limit. Clearing it
 * costs one re-measure per label, which is what opening the map cost anyway.
 */
const CACHE_LIMIT = 100_000;

function remember<T>(cache: Map<string, T>, key: string, value: T): T {
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, value);
  return value;
}

/**
 * Measures label text, and remembers it per label and font size.
 *
 * The cache is what makes real fonts affordable: measuring 10k labels on a
 * canvas cost ~225 ms cold and ~41 ms warm on the development machine, against
 * a 16 ms budget for an edit. After the first layout, an edit re-measures only
 * the label that changed.
 */
export class TextMeasurer {
  readonly #widthOf: WidthOf;
  readonly #labels = new Map<string, LabelLines>();
  readonly #widths = new Map<string, number>();

  constructor(widthOf: WidthOf) {
    this.#widthOf = widthOf;
  }

  /** A topic label's lines. Layout and renderer both call this. */
  label(text: string, fontSize: number = LABEL_FONT_SIZE, bold = false): LabelLines {
    const key = `${fontSize}|${bold ? 'b' : ''}|${text}`;
    return (
      this.#labels.get(key) ??
      remember(
        this.#labels,
        key,
        breakLines(text, LABEL_TEXT_WIDTH, (piece) =>
          this.#widthOf(piece, fontSize, bold),
        ),
      )
    );
  }

  /** One unwrapped string's width - a tag chip or a relation label. */
  width(text: string, fontSize: number): number {
    const key = `${fontSize}|${text}`;
    return (
      this.#widths.get(key) ?? remember(this.#widths, key, this.#widthOf(text, fontSize))
    );
  }

  /**
   * The box a label needs: its lines, padded. Rounded up to a whole pixel so
   * antialiasing at a glyph's edge has somewhere to fall.
   */
  labelSize(text: string, bold = false): Size {
    const { lines, width } = this.label(text, LABEL_FONT_SIZE, bold);
    return {
      width: Math.max(LABEL_MIN_WIDTH, Math.ceil(width) + 2 * LABEL_PAD_X),
      height: 2 * LABEL_PAD_Y + lines.length * LABEL_LINE_HEIGHT,
    };
  }
}

/**
 * The flat estimate, for Node and tests, where there are no fonts: 7.2px per
 * character at the 13.44px the old renderer drew at, scaled to the size asked.
 * Crude on purpose - nothing on screen in the app is sized by it.
 */
export const estimatedWidth: WidthOf = (text, fontSize, bold) =>
  [...text].length * 7.2 * (fontSize / 13.44) * (bold === true ? 1.08 : 1);

export const ESTIMATED_TEXT = new TextMeasurer(estimatedWidth);
