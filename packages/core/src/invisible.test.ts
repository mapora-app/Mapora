import { describe, expect, it } from 'vitest';
import { hasInvisible, revealInvisible, withoutInvisible } from './invisible.ts';

/** "hi" in Unicode's invisible tag characters: what a person cannot see and a model can read. */
const TAGGED = String.fromCodePoint(0xe0068, 0xe0069);

describe('characters that do not show', () => {
  it('are written out where a model would read them and a person would not see them', () => {
    expect(revealInvisible(`Buy milk${TAGGED}`)).toBe('Buy milk⟦U+E0068⟧⟦U+E0069⟧');
    expect(revealInvisible('a​b﻿c')).toBe('a⟦U+200B⟧b⟦U+FEFF⟧c');
    expect(revealInvisible('invoice‮fdp.exe')).toBe('invoice⟦U+202E⟧fdp.exe');
    expect(revealInvisible('one two\u0085three\u000Bfour')).toBe(
      'one⟦U+2028⟧two⟦U+0085⟧three⟦U+000B⟧four',
    );
    expect(revealInvisible('xㅤy')).toBe('x⟦U+3164⟧y');
  });

  it('give away a payload hidden in a run of variation selectors', () => {
    const smuggled = `😀${String.fromCodePoint(0xe0100, 0xe0101, 0xfe01)}`;
    expect(revealInvisible(smuggled)).toBe('😀⟦U+E0100⟧⟦U+E0101⟧⟦U+FE01⟧');
    expect(revealInvisible('☺️️')).toBe('☺⟦U+FE0F⟧⟦U+FE0F⟧');
  });

  it('leave alone what writing needs', () => {
    for (const text of [
      'Kuća i šupa - ćčšđž ЋЧШЂЖ',
      'مرحبا بالعالم',
      'می‌خواهم', // Persian: a non-joiner between letters
      '👨‍👩‍👧 family', // emoji joined with zero-width joiners
      '❤️ and ☺︎', // emoji and text presentation
      'two\nlines\tand a tab',
    ]) {
      expect(revealInvisible(text), text).toBe(text);
      expect(hasInvisible(text), text).toBe(false);
    }
  });

  it('do not pass as writing when they stand where writing would not put them', () => {
    expect(revealInvisible('‍start')).toBe('⟦U+200D⟧start');
    expect(revealInvisible('a‍‍b')).toBe('a⟦U+200D⟧⟦U+200D⟧b');
    expect(revealInvisible('word ‌')).toBe('word ⟦U+200C⟧');
  });

  it('are taken out of a name altogether', () => {
    expect(withoutInvisible('invoice‮fdp.exe')).toBe('invoicefdp.exe');
    expect(withoutInvisible(`report${TAGGED}.pdf`)).toBe('report.pdf');
  });
});
