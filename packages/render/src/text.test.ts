import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { baseDirectionOf } from './text.ts';

const LRI = '⁦';
const RLI = '⁧';
const FSI = '⁨';
const PDI = '⁩';

describe('baseDirectionOf', () => {
  it('reads Serbian, in either script, as left-to-right', () => {
    expect(baseDirectionOf('Topic 1')).toBe('ltr');
    expect(baseDirectionOf('Čačak — ćevapi, šljive, đak, žena!')).toBe('ltr');
    expect(baseDirectionOf('Ћирилица: ћчшђж ЋЧШЂЖ љњџ')).toBe('ltr');
  });

  it('reads Arabic and Hebrew as right-to-left, punctuation and all', () => {
    expect(baseDirectionOf('مرحبا بالعالم!')).toBe('rtl');
    expect(baseDirectionOf('שלום!')).toBe('rtl');
  });

  // The whole point of first-STRONG: what comes before the first letter does
  // not get a vote.
  it('passes over digits, punctuation, spaces, emoji and combining marks', () => {
    expect(baseDirectionOf('123 مرحبا')).toBe('rtl');
    expect(baseDirectionOf('!!! (שלום)')).toBe('rtl');
    expect(baseDirectionOf('🙂 שלום')).toBe('rtl');
    expect(baseDirectionOf('(2026) Plan')).toBe('ltr');
    // Arabic-Indic digits are Arabic NUMBERS, not Arabic letters: not strong.
    expect(baseDirectionOf('١٢ plan')).toBe('ltr');
    // A shadda sits in the Arabic block but is a combining mark: not strong.
    expect(baseDirectionOf('ّplan')).toBe('ltr');
  });

  // Both are strong LTR as whole categories in the Unicode data, with no
  // exceptions - checked against the browser across every code point.
  it('counts private use and spacing marks as strong left-to-right', () => {
    expect(baseDirectionOf(' שלום')).toBe('ltr'); // an icon-font glyph
    expect(baseDirectionOf('\u{F0000} שלום')).toBe('ltr'); // plane-15 private use
    expect(baseDirectionOf('ः שלום')).toBe('ltr'); // Devanagari visarga
  });

  it('falls back to left-to-right when nothing is strong', () => {
    expect(baseDirectionOf('')).toBe('ltr');
    expect(baseDirectionOf('123 - 456!')).toBe('ltr');
    expect(baseDirectionOf('🙂🙂')).toBe('ltr');
  });

  it('obeys the three directional marks', () => {
    expect(baseDirectionOf('‏plan')).toBe('rtl'); // RLM
    expect(baseDirectionOf('؜plan')).toBe('rtl'); // ALM
    expect(baseDirectionOf('‎שלום')).toBe('ltr'); // LRM
  });

  it('skips whatever sits inside an isolate', () => {
    expect(baseDirectionOf(`${RLI}plan${PDI} שלום`)).toBe('rtl');
    expect(baseDirectionOf(`${LRI}שלום${PDI} plan`)).toBe('ltr');
    expect(baseDirectionOf(`${FSI}${LRI}x${PDI}y${PDI} שלום`)).toBe('rtl');
    // A PDI with nothing open closes nothing, and an isolate never closed
    // hides everything after it.
    expect(baseDirectionOf(`${PDI} שלום`)).toBe('rtl');
    expect(baseDirectionOf(`${LRI}plan`)).toBe('ltr');
    expect(baseDirectionOf(`${LRI}שלום`)).toBe('ltr');
  });

  it('knows the other right-to-left scripts, astral ones included', () => {
    expect(baseDirectionOf('ܫܠܡܐ')).toBe('rtl'); // Syriac
    expect(baseDirectionOf('ދިވެހި')).toBe('rtl'); // Thaana
    expect(baseDirectionOf('ߒߞߏ')).toBe('rtl'); // NKo
    expect(baseDirectionOf('\u{1E900}\u{1E901}')).toBe('rtl'); // Adlam
    expect(baseDirectionOf('\u{10900}')).toBe('rtl'); // Phoenician
    expect(baseDirectionOf('ﻻ')).toBe('rtl'); // Arabic presentation form B
    expect(baseDirectionOf('שׁ')).toBe('rtl'); // Hebrew presentation form
  });

  // Each block boundary has a left-to-right neighbour right beside it, and an
  // off-by-a-block range would flip it.
  it('leaves the left-to-right neighbours of those blocks alone', () => {
    expect(baseDirectionOf('ﬁ')).toBe('ltr'); // Latin ligature fi, U+FB01
    expect(baseDirectionOf('\u{11005}')).toBe('ltr'); // Brahmi, after the RTL range
    expect(baseDirectionOf('\u{1E7E0}')).toBe('ltr'); // Ethiopic, before Mende Kikakui
    expect(baseDirectionOf('ՠ')).toBe('ltr'); // Armenian, before Hebrew
    expect(baseDirectionOf('ऀ')).toBe('ltr'); // Devanagari, after Arabic Ext-A
    expect(baseDirectionOf('中文')).toBe('ltr');
    expect(baseDirectionOf('Ελληνικά')).toBe('ltr');
  });

  const neutral = fc.constantFrom(' ', '1', '!', '(', '—', '🙂', '٣', 'ّ', '.', '‍');
  const anyText = fc.string({ unit: 'grapheme', maxLength: 12 });

  it('ignores any prefix of non-strong characters', () => {
    fc.assert(
      fc.property(fc.array(neutral, { maxLength: 6 }), anyText, (prefix, text) => {
        expect(baseDirectionOf(prefix.join('') + text)).toBe(baseDirectionOf(text));
      }),
      { numRuns: 500 },
    );
  });

  it('ignores anything wrapped in a closed isolate', () => {
    const noIsolates = anyText.filter((text) => !/[⁦-⁩]/.test(text));
    fc.assert(
      fc.property(noIsolates, anyText, (inside, text) => {
        expect(baseDirectionOf(`${LRI}${inside}${PDI}${text}`)).toBe(
          baseDirectionOf(text),
        );
      }),
      { numRuns: 500 },
    );
  });
});
