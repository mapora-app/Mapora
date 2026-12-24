import { describe, expect, it } from 'vitest';
import { syntheticDocument, type MaporaDocument, type TopicId } from '@mapora/core';
import { horizontalLayout } from './horizontal.ts';
import { outlineLayout } from './outline.ts';
import { radialLayout } from './radial.ts';
import { treeDownLayout } from './tree-down.ts';
import type { Layout } from './tree.ts';

const ENGINES: Record<string, (document: MaporaDocument) => Layout> = {
  horizontal: (d) => horizontalLayout(d),
  treeDown: (d) => treeDownLayout(d),
  outline: (d) => outlineLayout(d),
  radial: (d) => radialLayout(d),
};

// Branching 3, 100 topics: deep enough for a collapse inside a collapse.
const BASE = syntheticDocument({ topics: 100, branching: 3 });

function collapse(document: MaporaDocument, ...ids: TopicId[]): MaporaDocument {
  const set = new Set(ids);
  return {
    ...document,
    topics: document.topics.map((t) => (set.has(t.id) ? { ...t, collapsed: true } : t)),
  };
}

function descendants(document: MaporaDocument, id: TopicId): TopicId[] {
  const out: TopicId[] = [];
  const stack = document.topics.filter((t) => t.parent === id).map((t) => t.id);
  while (stack.length > 0) {
    const next = stack.pop()!;
    out.push(next);
    stack.push(...document.topics.filter((t) => t.parent === next).map((t) => t.id));
  }
  return out;
}

const branch = BASE.topics.find((t) => t.parent === BASE.root)!.id;
const inner = BASE.topics.find((t) => t.parent === branch)!.id;

describe('collapsed branches', () => {
  for (const [name, engine] of Object.entries(ENGINES)) {
    describe(name, () => {
      it('leaves a collapsed topic on screen and everything under it off', () => {
        const layout = engine(collapse(BASE, branch));
        const below = descendants(BASE, branch);
        expect(below.length).toBeGreaterThan(3);
        expect(layout.nodes.has(branch)).toBe(true);
        for (const id of below) expect(layout.nodes.has(id)).toBe(false);
        expect(layout.nodes.size).toBe(BASE.topics.length - below.length);
        expect(layout.hidden.get(branch)).toBe(below.length);
      });

      // The inner collapse is itself hidden, so it gets no marker of its own.
      it('counts only the outermost collapse', () => {
        const layout = engine(collapse(BASE, branch, inner));
        expect(layout.hidden.get(branch)).toBe(descendants(BASE, branch).length);
        expect(layout.hidden.has(inner)).toBe(false);
      });

      it('collapsing the root leaves the root', () => {
        const layout = engine(collapse(BASE, BASE.root));
        expect([...layout.nodes.keys()]).toEqual([BASE.root]);
        expect(layout.hidden.get(BASE.root)).toBe(BASE.topics.length - 1);
      });

      it('a collapsed leaf hides nothing and gets no marker', () => {
        const leaf = BASE.topics.at(-1)!.id;
        const layout = engine(collapse(BASE, leaf));
        expect(layout.nodes.has(leaf)).toBe(true);
        expect(layout.hidden.size).toBe(0);
      });

      it('with nothing collapsed, lays out exactly as before', () => {
        const layout = engine(BASE);
        expect(layout.nodes.size).toBe(BASE.topics.length);
        expect(layout.hidden.size).toBe(0);
      });
    });
  }
});
