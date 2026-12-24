import { describe, expect, it } from 'vitest';
import { syntheticDocument, type Topic } from '@mapora/core';
import { DRAWN_STYLE_KEYS, setStyle } from './topic-edits.ts';

const topic = (style?: Record<string, unknown>): Topic => {
  const t = syntheticDocument({ topics: 2 }).topics[1]!;
  return style === undefined ? t : { ...t, style };
};

describe("a topic's style, edited", () => {
  it('sets and clears keys, and leaves none behind when nothing is left', () => {
    expect(setStyle(topic(), { fill: '#dbeafe' })).toEqual([
      { op: 'patchTopic', id: topic().id, patch: { style: { fill: '#dbeafe' } } },
    ]);
    expect(setStyle(topic({ fill: '#dbeafe' }), { fill: undefined })[0]).toMatchObject({
      patch: { style: undefined },
    });
    expect(setStyle(topic({ fill: '#dbeafe' }), { fill: '#dbeafe' })).toEqual([]);
  });

  it('keeps what it does not draw - a style from MindManager, or a newer version - even through Clear style', () => {
    const kept = topic({ fill: '#dbeafe', bold: true, mmShadow: 'soft' });
    const cleared = setStyle(
      kept,
      Object.fromEntries(DRAWN_STYLE_KEYS.map((k) => [k, undefined])),
    );
    expect(cleared[0]).toMatchObject({ patch: { style: { mmShadow: 'soft' } } });
  });
});
