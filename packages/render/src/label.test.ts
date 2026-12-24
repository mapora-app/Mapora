import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  LABEL_FONT_SIZE,
  LABEL_LINE_HEIGHT,
  LABEL_MAX_WIDTH,
  LABEL_MIN_WIDTH,
  TextMeasurer,
  breakLines,
} from './label.ts';
import { fakeWidth } from './fake-font.ts';

const at = (text: string): number => fakeWidth(text, LABEL_FONT_SIZE);

const GRAPHEMES = new Intl.Segmenter('und', { granularity: 'grapheme' });
const graphemeCount = (text: string): number => [...GRAPHEMES.segment(text)].length;
const stripSpace = (text: string): string => text.replace(/\s+/gu, '');

/** Text a real map might hold, and text built to stress the breaker. */
const label = fc.oneof(
  fc.string({ unit: 'grapheme', maxLength: 140 }),
  fc
    .array(
      fc.constantFrom(
        'plan',
        'Quarterly',
        'MINDMANAGER',
        'Čačak',
        'ćevapi,',
        '—',
        '(draft)',
        '会议记录和后续行动',
        'สวัสดีครับ',
        'مرحبا',
        '👩‍👩‍👧',
        'é',
        'Supercalifragilisticexpialidocious',
        '\n',
      ),
      { maxLength: 30 },
    )
    .map((words) => words.join(' ')),
);

describe('breakLines', () => {
  it('measures a label that fits exactly once, and keeps it whole', () => {
    let calls = 0;
    const result = breakLines('Weekly review', 268, (text) => {
      calls += 1;
      return at(text);
    });
    expect(result.lines).toEqual(['Weekly review']);
    expect(calls).toBe(1);
  });

  it('never lets a line run wider than allowed, unless it is one grapheme', () => {
    fc.assert(
      fc.property(label, fc.integer({ min: 20, max: 300 }), (text, maxWidth) => {
        for (const line of breakLines(text, maxWidth, at).lines) {
          if (graphemeCount(line) > 1) expect(at(line)).toBeLessThanOrEqual(maxWidth);
        }
      }),
      { numRuns: 400 },
    );
  });

  it('loses no character, and reorders none', () => {
    fc.assert(
      fc.property(label, fc.integer({ min: 20, max: 300 }), (text, maxWidth) => {
        const { lines } = breakLines(text, maxWidth, at);
        expect(stripSpace(lines.join(''))).toBe(stripSpace(text));
      }),
      { numRuns: 400 },
    );
  });

  // Splitting e + combining acute, or a family emoji, between lines would
  // leave a stray accent or half a family at the start of the next one.
  it('never splits a grapheme across lines', () => {
    fc.assert(
      fc.property(label, fc.integer({ min: 20, max: 300 }), (text, maxWidth) => {
        const { lines } = breakLines(text, maxWidth, at);
        const counted = lines.reduce(
          (sum, line) => sum + graphemeCount(stripSpace(line)),
          0,
        );
        expect(counted).toBe(graphemeCount(stripSpace(text)));
      }),
      { numRuns: 400 },
    );
  });

  it('reports the widest line it produced', () => {
    fc.assert(
      fc.property(label, fc.integer({ min: 20, max: 300 }), (text, maxWidth) => {
        const { lines, width } = breakLines(text, maxWidth, at);
        expect(width).toBeCloseTo(Math.max(0, ...lines.map(at)), 9);
      }),
      { numRuns: 200 },
    );
  });

  it('breaks between words, and keeps hard line breaks', () => {
    expect(breakLines('alpha beta gamma', at('alpha beta'), at).lines).toEqual([
      'alpha beta',
      'gamma',
    ]);
    expect(breakLines('one\ntwo', 268, at).lines).toEqual(['one', 'two']);
  });

  it('never starts a line with a comma or a dash, nor ends one with an opening bracket', () => {
    expect(breakLines('one, two', at('one,'), at).lines).toEqual(['one,', 'two']);
    expect(breakLines('Čačak — ćevapi', at('Čačak —'), at).lines).toEqual([
      'Čačak —',
      'ćevapi',
    ]);
    // Wide enough for "(draft)" alone, which "plan (" also fits in - so only
    // the rule decides whether the bracket goes with "plan" or with "draft".
    expect(breakLines('plan (draft)', at('(draft)'), at).lines).toEqual([
      'plan',
      '(draft)',
    ]);
  });

  // No spaces to break at: the segmenter's dictionary finds the words.
  it('breaks Chinese between words, not mid-word', () => {
    const { lines } = breakLines('会议记录和后续行动', at('会议记录'), at);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('')).toBe('会议记录和后续行动');
    expect(lines[0]).toBe('会议记录');
  });

  it('splits a word wider than any line between graphemes', () => {
    const { lines } = breakLines('Supercalifragilisticexpialidocious', 60, at);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join('')).toBe('Supercalifragilisticexpialidocious');
  });

  it('places a grapheme wider than the line, rather than looping or dropping it', () => {
    expect(breakLines('会', 5, at).lines).toEqual(['会']);
    expect(breakLines('', 268, at)).toEqual({ lines: [''], width: 0 });
  });
});

describe('TextMeasurer', () => {
  it('measures each label once per font size, then answers from the cache', () => {
    let calls = 0;
    const text = new TextMeasurer((s, size) => {
      calls += 1;
      return fakeWidth(s, size);
    });
    const first = text.label('Weekly review');
    expect(text.label('Weekly review')).toBe(first); // the same object
    expect(calls).toBe(1);

    // A different size is a different measurement, not a cache hit.
    expect(text.label('Weekly review', 20).width).toBeGreaterThan(first.width);
    expect(calls).toBe(2);
  });

  it('caches unwrapped widths per size too', () => {
    let calls = 0;
    const text = new TextMeasurer((s, size) => {
      calls += 1;
      return fakeWidth(s, size);
    });
    text.width('urgent', 10);
    text.width('urgent', 10);
    text.width('urgent', 11);
    expect(calls).toBe(2);
  });

  it('sizes a box from its lines: one line is 32px, each more adds a line height', () => {
    const text = new TextMeasurer(fakeWidth);
    expect(text.labelSize('Plan')).toEqual({ width: LABEL_MIN_WIDTH, height: 32 });
    const long =
      'Write the migration guide for the new container format before the release';
    const lines = text.label(long).lines.length;
    expect(lines).toBeGreaterThan(1);
    expect(text.labelSize(long).height).toBe(32 + (lines - 1) * LABEL_LINE_HEIGHT);
    expect(text.labelSize(long).width).toBeLessThanOrEqual(LABEL_MAX_WIDTH);
  });

  // The old estimate gave 8-character labels two lines. Width is real now,
  // but the property is worth keeping: one line of text, one line of box.
  it('gives every label that fits on one line a one-line box', () => {
    const text = new TextMeasurer(fakeWidth);
    for (let n = 1; n <= 30; n++) {
      expect(text.labelSize('x'.repeat(n)).height, `${n} characters`).toBe(32);
    }
  });
});
