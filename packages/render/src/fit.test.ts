/**
 * The guarantee the label-overflow fix exists for, tested end to end: lay a
 * map out with a measurer, draw it with the same one, and every line of every
 * label lands inside its own box - in all four layouts, with every decoration,
 * in a font whose glyphs are not all one width.
 *
 * Before ADR-0018 a 73-character label ran 242px out of its box, because the
 * layout planned two lines and the renderer drew one.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  revealInvisible,
  syntheticDocument,
  type MaporaDocument,
  type TagId,
} from '@mapora/core';
import {
  horizontalLayout,
  outlineLayout,
  radialLayout,
  treeDownLayout,
  type Layout,
  type Measure,
} from '@mapora/layout';
import {
  LIGHT_THEME,
  decoratedMeasure,
  drawMap,
  textBoxOf,
  type DrawContext,
  type TextAlign,
  type TextBaseline,
} from './draw.ts';
import { fakeWidth } from './fake-font.ts';
import {
  LABEL_FONT_SIZE,
  LABEL_LINE_HEIGHT,
  LABEL_PAD_X,
  LABEL_PAD_Y,
  TextMeasurer,
} from './label.ts';
import { indexOf } from './spatial.ts';
import { createViewport } from './viewport.ts';

interface Drawn {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly font: string;
}

/** Records where each string was drawn, and in what font. */
class Recorder implements DrawContext {
  readonly drawn: Drawn[] = [];
  fillStyle: string | object = '';
  strokeStyle: string | object = '';
  lineWidth = 1;
  font = '';
  textAlign: TextAlign = 'start';
  textBaseline: TextBaseline = 'alphabetic';
  direction: 'ltr' | 'rtl' | 'inherit' = 'inherit';
  globalAlpha = 1;
  save(): void {}
  restore(): void {}
  setTransform(): void {}
  clearRect(): void {}
  beginPath(): void {}
  closePath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  quadraticCurveTo(): void {}
  fill(): void {}
  stroke(): void {}
  fillText(text: string, x: number, y: number): void {
    this.drawn.push({ text, x, y, font: this.font });
  }
}

const ENGINES: Record<string, (document: MaporaDocument, measure: Measure) => Layout> = {
  horizontal: horizontalLayout,
  treeDown: treeDownLayout,
  outline: outlineLayout,
  radial: radialLayout,
};

const LABEL_FONT = `${LABEL_FONT_SIZE}px ${LIGHT_THEME.fontFamily}`;
const GRAPHEMES = new Intl.Segmenter('und', { granularity: 'grapheme' });
const EPSILON = 1e-6;

const label = fc.oneof(
  fc.string({ unit: 'grapheme', maxLength: 120 }),
  fc.constantFrom(
    'Plan',
    'MINDMANAGER EXPORT',
    '会议记录和后续行动',
    'Čačak — ćevapi, šljive, đak, žena · ĆČŠĐŽ',
    'Write the migration guide for the new container format before the release',
    'Supercalifragilisticexpialidocious and more',
    'one\ntwo\nthree',
  ),
);

/** The schema allows exactly these. */
type Priority = 1 | 2 | 3 | 4 | 5;

const topicSpec = fc.record({
  text: label,
  priority: fc.option(fc.constantFrom<Priority>(1, 2, 3, 4, 5), { nil: undefined }),
  progress: fc.option(fc.integer({ min: 0, max: 100 }), { nil: undefined }),
  tagged: fc.boolean(),
});

type Spec = {
  text: string;
  priority: Priority | undefined;
  progress: number | undefined;
  tagged: boolean;
};

function documentOf(specs: readonly Spec[]): MaporaDocument {
  const base = syntheticDocument({ topics: specs.length, branching: 3 });
  return {
    ...base,
    tags: { urgent: { label: 'urgent' }, local: { label: '紧急' } },
    topics: base.topics.map((topic, i) => {
      const spec = specs[i]!;
      const task = {
        ...(spec.priority !== undefined ? { priority: spec.priority } : {}),
        ...(spec.progress !== undefined ? { progress: spec.progress } : {}),
      };
      return {
        ...topic,
        text: [{ t: spec.text }],
        ...(Object.keys(task).length > 0 ? { task } : {}),
        ...(spec.tagged ? { tags: ['urgent' as TagId, 'local' as TagId] } : {}),
      };
    }),
  };
}

describe('every label fits its box', () => {
  for (const [name, engine] of Object.entries(ENGINES)) {
    it(`in the ${name} layout`, () => {
      fc.assert(
        fc.property(fc.array(topicSpec, { minLength: 1, maxLength: 20 }), (specs) => {
          const document = documentOf(specs);
          const text = new TextMeasurer(fakeWidth);
          const layout = engine(document, decoratedMeasure(text));

          // Scale 1, framing everything: full detail and nothing culled, so
          // every label is drawn and every one is checked.
          const b = layout.bounds;
          const viewport = {
            ...createViewport(b.maxX - b.minX + 400, b.maxY - b.minY + 400),
            centreX: (b.minX + b.maxX) / 2,
            centreY: (b.minY + b.maxY) / 2,
          };
          const context = new Recorder();
          const stats = drawMap(context, layout, indexOf(layout), viewport, document, {
            text,
          });
          expect(stats.detail).toBe('full');
          expect(stats.nodesCulled).toBe(0);

          const labelLines = context.drawn.filter((d) => d.font === LABEL_FONT);
          let expectedTotal = 0;

          for (const topic of document.topics) {
            const node = layout.nodes.get(topic.id)!;
            const box = textBoxOf(node, topic);
            const centreX = box.x + box.width / 2;
            // Drawn as it reads: characters that do not show, written out.
            const expected = text.label(
              revealInvisible(topic.text.map((run) => run.t).join('')),
            ).lines;
            expectedTotal += expected.length;

            // The lines drawn here are exactly the lines measured, in order.
            const here = labelLines.filter(
              (d) =>
                Math.abs(d.x - centreX) < EPSILON &&
                d.y > box.y &&
                d.y < box.y + box.height,
            );
            expect(here.map((d) => d.text)).toEqual(expected);

            for (const line of here) {
              // Horizontally inside the padding, unless it is one grapheme too
              // wide for any box - which nothing can fix.
              const half = fakeWidth(line.text, LABEL_FONT_SIZE) / 2;
              if ([...GRAPHEMES.segment(line.text)].length > 1) {
                expect(line.x - half).toBeGreaterThanOrEqual(
                  box.x + LABEL_PAD_X - EPSILON,
                );
                expect(line.x + half).toBeLessThanOrEqual(
                  box.x + box.width - LABEL_PAD_X + EPSILON,
                );
              }
              // Vertically inside the padding, whatever the decoration rows.
              expect(line.y - LABEL_LINE_HEIGHT / 2).toBeGreaterThanOrEqual(
                box.y + LABEL_PAD_Y - EPSILON,
              );
              expect(line.y + LABEL_LINE_HEIGHT / 2).toBeLessThanOrEqual(
                box.y + box.height - LABEL_PAD_Y + EPSILON,
              );
            }
          }

          // Nothing drawn in the label font that no topic accounts for.
          expect(labelLines.length).toBe(expectedTotal);
        }),
        { numRuns: 60 },
      );
    });
  }
});
