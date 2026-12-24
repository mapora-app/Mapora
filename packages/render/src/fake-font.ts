/**
 * A stand-in font for tests. Not exported from the package.
 *
 * Its glyphs differ in width, like a real font's - capitals wide, i and l
 * narrow, Han full-width - which is what exposes a breaker or a box that only
 * works when every character is the same size. Deterministic, so a failing
 * property test replays exactly.
 */
import { LABEL_FONT_SIZE, type WidthOf } from './label.ts';

const HAN = /\p{sc=Han}/u;
const WIDE = /[A-ZČĆŠĐŽ]/u;
const NARROW = /[il.,'|]/;

export const fakeWidth: WidthOf = (text, fontSize) => {
  let width = 0;
  for (const ch of text) {
    if (HAN.test(ch)) width += 13.5;
    else if (WIDE.test(ch)) width += 9;
    else if (NARROW.test(ch)) width += 3;
    else if (ch === ' ') width += 4;
    else width += 6.5;
  }
  return (width * fontSize) / LABEL_FONT_SIZE;
};
