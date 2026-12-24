# ADR-0017 — Left/right is the default layout; radial is a view

**Status:** accepted · **Date:** 2026-10-20 · Corrects an assumption in [09](../09-roadmap.md)

## Context

The roadmap said M1 would ship "one engine (radial)". That was an assumption,
and building the renderer disproved it.

Radial allocates each topic a sector of `2π / branching^depth`, and the chord
constraint then forces the ring's radius to grow to keep boxes from touching.
Radius therefore grows **geometrically with depth**, in both directions at once,
producing a square of mostly whitespace:

| topics | left/right (w × h) | radial (square) | wasted area |
| ------ | ------------------ | --------------- | ----------- |
| 30     | 932 × 560          | 1,811           | 6×          |
| 120    | 1,327 × 2,804      | 5,656           | 8×          |
| 500    | 1,722 × 9,492      | 21,676          | 29×         |
| 2,000  | 1,920 × 38,004     | 85,804          | **101×**    |

At 2,000 topics a radial map cannot be framed on screen even at minimum zoom,
and at 120 it already renders as dots. A 56-topic personal map — the real one
this project exists to replace — comes out unreadable.

## Decision

**`horizontalLayout` is the default.** Radial stays, as a view worth having for
a shallow map and as the thing the overlap reasoning was worked out on.

Left/right places the root in the middle, splits its children between the two
sides at whichever point balances their vertical extents, and stacks siblings
vertically. Depth costs one column; a sibling costs its own height.

The engines share `indexTree`, extracted when the second one needed it: two
copies of "document to indexed tree with sizes" would be rule 5 happening in
slow motion, and the indexing is where the performance work lives.

## Consequences

**Measured as area, not as longest dimension.** The first version of the test
asserted that left/right grows more slowly in its longest dimension, and that
is simply false: 2,000 topics need roughly 2,000 box-heights of vertical space
in _any_ layout that shows them readably, so both grow similarly on that axis.
What differs is the other one — left/right stays about as wide as its depth
demands. Measuring the wrong thing nearly shipped a claim that does not hold.

**No diagonal reasoning needed.** Radial spaces nodes by their diagonal because
a box at 45° presents neither dimension to its neighbour. Here boxes are never
rotated, so two nodes can only collide if they share a column _and_ a vertical
band, and both are disjoint by construction. The no-overlap property is
structural rather than arithmetic.

**Performance is unchanged**: 10k in 25 ms, 50k in 225 ms, against a 250 ms
budget — the same order as radial, because they share the index.

**The 16 ms frame question is unaffected.** Layout still owns the frame and
repaint is still nearly free, so the incremental-layout conclusion in
[08](../08-quality-gates.md) stands.
