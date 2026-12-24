import { describe, expect, it } from 'vitest';
import { syntheticDocument, type Topic } from '@mapora/core';
import { estimateSize } from './tree.ts';

const BASE = syntheticDocument({ topics: 1 }).topics[0]!;
const topic = (text: string): Topic => ({ ...BASE, text: [{ t: text }] });

describe('estimateSize', () => {
  // The bug: 8 characters gave a ratio of 1.0000000000000002, rounded up to
  // two lines. Every length is checked, not just 8, because which lengths a
  // floating-point slip hits depends on the constants and is not obvious.
  it('gives every label that fits on one line a one-line box', () => {
    for (let n = 1; n <= 37; n++) {
      expect(estimateSize(topic('x'.repeat(n))).height, `${n} characters`).toBe(32);
    }
  });

  it('wraps once the 280px cap is reached, and only then', () => {
    expect(estimateSize(topic('x'.repeat(37))).width).toBeLessThan(280);
    expect(estimateSize(topic('x'.repeat(38))).width).toBe(280);
    expect(estimateSize(topic('x'.repeat(38))).height).toBe(52);
    expect(estimateSize(topic('x'.repeat(80))).height).toBe(72);
  });

  it('is unchanged for every length the old arithmetic got right', () => {
    const old = (n: number) => {
      const width = Math.min(280, Math.max(48, 12 + n * 7.2));
      const lines = Math.max(1, Math.ceil((n * 7.2) / (width - 12)));
      return { width, height: 12 + lines * 20 };
    };
    for (let n = 0; n <= 200; n++) {
      if (n === 8) continue; // the one length it got wrong
      const size = estimateSize(topic('x'.repeat(n)));
      expect(size.width, `${n} characters`).toBeCloseTo(old(n).width, 9);
      expect(size.height, `${n} characters`).toBe(old(n).height);
    }
  });
});
