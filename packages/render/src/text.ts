/**
 * Which way a piece of user text reads, decided by the text itself.
 *
 * A canvas does not do this on its own. Its `direction` defaults to
 * `inherit`, which takes the page's base direction - LTR here - for every
 * string it draws. Shaping and the ordering of mixed runs still come out right
 * under that, which is why the bug hides: what goes wrong is the PARAGRAPH
 * level. A label written entirely in Arabic or Hebrew gets an LTR paragraph,
 * and its closing punctuation lands on the wrong end - an RTL reader meets the
 * "!" first.
 *
 * The rule is the one `dir="auto"` applies, Unicode Bidi P2-P3: the first
 * strong character wins. Digits, punctuation, spaces, emoji and combining
 * marks are not strong and are passed over; text inside an isolate
 * (LRI/RLI/FSI ... PDI) is skipped entirely. No strong character at all means
 * LTR, as it does for `dir="auto"`.
 *
 * JavaScript regexes cannot ask for a character's Bidi_Class, so it is
 * reconstructed. Checked against the browser's own `dir="auto"` - which reads
 * the real Unicode data - across every assigned code point:
 *
 * - Letters are strong, and every right-to-left letter lies in `RTL_BLOCKS`.
 * - Private use (icon fonts) and spacing marks are strong LTR as WHOLE
 *   categories, no exceptions, so they are matched by category.
 * - What is left over is symbols, non-Latin digits, punctuation marks and a
 *   few modifier letters whose direction varies WITHIN their category (Ⓐ is
 *   strong LTR, ★ is neutral). No category rule can be exact there; only the
 *   Unicode table can. They decide a label's direction only when they are its
 *   first strong character, and are recorded as a known gap.
 *
 * One deliberate difference from `dir="auto"`: HTML ignores isolate controls
 * when it looks for the first strong character, and Unicode's plain-text rule
 * (P2) skips what is inside them. A label is plain text, so P2 it is.
 */

export type TextDirection = 'ltr' | 'rtl';

/** Blocks whose letters are right-to-left (Bidi_Class R or AL). */
const RTL_BLOCKS: readonly (readonly [number, number])[] = [
  // Hebrew, Arabic, Syriac, Arabic Supplement, Thaana, NKo, Samaritan,
  // Mandaic, Syriac Supplement, Arabic Extended-B and -A.
  [0x0590, 0x08ff],
  // Hebrew and Arabic presentation forms A. Starts after the Latin ligatures
  // at U+FB00-FB06, which are left-to-right.
  [0xfb1d, 0xfdff],
  // Arabic presentation forms B.
  [0xfe70, 0xfeff],
  // The historic right-to-left scripts: Phoenician, Kharoshthi, Avestan,
  // Old Hungarian, Hanifi Rohingya, Yezidi, Sogdian and the rest. Brahmi, at
  // U+11000, is where left-to-right resumes.
  [0x10800, 0x10fff],
  // Mende Kikakui, Adlam, the Siyaq numbers and the Arabic mathematical
  // alphabet. The block before it (Glagolitic Supplement, Wancho...) is LTR.
  [0x1e800, 0x1efff],
];

const LRM = 0x200e;
const RLM = 0x200f;
const ALM = 0x061c;
const ISOLATE_OPEN = new Set([0x2066, 0x2067, 0x2068]); // LRI, RLI, FSI
const ISOLATE_CLOSE = 0x2069; // PDI

const LETTER = /\p{L}/u;
/** Whole categories that are strong left-to-right: private use, spacing marks. */
const ALWAYS_LTR = /[\p{Co}\p{Mc}]/u;

function inRtlBlock(code: number): boolean {
  for (const [from, to] of RTL_BLOCKS) {
    if (code >= from && code <= to) return true;
  }
  return false;
}

export function baseDirectionOf(text: string): TextDirection {
  let isolated = 0;
  for (const character of text) {
    const code = character.codePointAt(0)!;

    // Nearly every label in practice starts with an ASCII letter, and this
    // runs once per drawn label per frame. Answer those without a regex.
    if (isolated === 0 && code < 0x80) {
      if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) return 'ltr';
      continue;
    }

    if (ISOLATE_OPEN.has(code)) {
      isolated += 1;
      continue;
    }
    if (code === ISOLATE_CLOSE) {
      // An unmatched PDI closes nothing, per the algorithm.
      if (isolated > 0) isolated -= 1;
      continue;
    }
    if (isolated > 0) continue;

    if (code === LRM) return 'ltr';
    if (code === RLM || code === ALM) return 'rtl';
    if (ALWAYS_LTR.test(character)) return 'ltr';
    if (LETTER.test(character)) return inRtlBlock(code) ? 'rtl' : 'ltr';
  }
  return 'ltr';
}
