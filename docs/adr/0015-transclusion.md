# ADR-0015 — Transclusion, reserved but not implemented

**Status:** accepted · **Date:** 2026-10-20 · **One-way door #1**

## Context

A concept belongs in more than one place. "Load testing" sits under both
_quality_ and _launch_; a risk belongs to the project it threatens and to the
register that tracks it. The document model gives every topic exactly one
parent, so one of those homes has to win.

Labelled relations already express _see also_, and they are not a substitute.
A relation is not structural: `get_outline(depth: 2)` will not show the topic in
both places, and the outline is the thing an agent actually reads.

That matters more than it first appears, because of why the tree is worth having
at all.

### The knowledge-store argument, stated so it can be judged later

Every LLM knowledge system has the same bottleneck: what goes in the context
window. Similarity search answers by distance and discards structure. A
knowledge graph answers by traversal and has no natural stopping point — which
is why GraphRAG spends LLM calls on community detection and cluster summaries.
**Graphs have no canonical summary; producing one is an open problem.**

A tree has one at every depth, for free, and the author endorsed it by building
the map that way. Three things fall out that a flat graph discards:

- **sibling order is information** — the author ranked those topics
- **depth is semantic** — depth 1 is a pillar, depth 4 is a detail, and that is
  not the same as distance from an arbitrary start node
- **the decomposition is human-validated** — an extracted graph makes every
  structural decision itself, and a confident decomposition is indistinguishable
  from a good one

So the defensible claim is narrow: the tree is not a worse graph, it is the
**index over** one — a canonical, author-validated, coherent compression at
every scale. The format is already a spanning tree with labelled relations
crossing it, which is exactly that shape.

Multi-parent is the one real hole in it.

## Options

**Multi-parent — a true DAG.** Rejected, and not marginally. Loro's movable
tree gives a node one parent; `order` as a position has no meaning under two
parents; invariant 2's ancestor walk becomes a DAG traversal; the Markdown
projection has no answer for where the topic appears; and `moveTopic`'s inverse
stops being a single move. It costs essentially everything built so far, to buy
a property the author has not yet needed.

**Tags and saved queries.** Cheap, already planned, and genuinely useful — but a
query result has no authored order and no nesting, which is precisely the
property that made the tree worth indexing with.

**Transclusion.** A normal tree node that _references_ another topic's subtree
rather than owning content. The tree stays a tree: one parent each, `order`
unchanged, the CRDT untouched, undo untouched.

## Decision

**Reserve `transclude` in schema v0, validated and unexecuted.** Same pattern as
`rules[]` in [ADR-0009](0009-rules-derived-vs-effect.md): the schema is the
irreversible half and is cheap now; the engine is reversible and can wait.

```jsonc
"transclude": {
  "target": "t_...",   // the topic whose subtree this references
  "depth": 2           // optional; absent means the whole subtree
}
```

The semantics are decided here even though nothing executes them, because
deciding them later under pressure is how formats acquire undefined behaviour.

1. **A transcluding topic is a real node.** Its own id, parent, order and
   provenance. Its `text` is a label, not the target's.
2. **Nothing is copied.** The target's subtree is referenced; edits to the
   target are seen everywhere it appears.
3. **Writes address the target, never the transclusion.** An agent editing a
   transcluded topic must use the target's canonical id, which keeps
   [ADR-0012](0012-agent-api-contract.md)'s addressing rule intact and avoids
   "I edited it here and it changed over there".
4. **Deleting a target cascades to its transclusions**, exactly as deleting a
   parent cascades to children. Invariant 3 stays clean — every reference
   resolves — and the delete inverse already captures removed topics, so undo
   restores them.
5. **Cycles stop expansion; they do not corrupt anything.** Expansion is a
   read-time fold with a visited set: if the target is already on the path, stop
   and mark it. Deterministic, convergent, no coordination.
6. **The projection does not expand by default.** A transclusion renders as a
   reference, because expanding by default would blow the token budget and break
   the lossless subset. Expansion is opt-in.

```markdown
- Deliberate practice {#t7k transclude=t3q}
```

### Why this is much safer than multi-parent

Worth stating plainly, because it is the crux. A tree-move cycle **detaches
data** — the nodes in the cycle become unreachable from the root, which is the
failure the convergence fuzzer exists to catch. A transclusion cycle is
**harmless**: expansion is a read, so the visited set simply stops it. One is a
data-loss bug; the other is a rendering decision.

### Why this lands in v0 rather than bumping the version

[docs/03](../03-file-format.md) says additive changes bump the minor version.
No `.mapora` file exists outside this repository's tests, and gate 4 — two-way
migrations — is not built, because there is nothing to migrate between.
Bumping now would be ceremony: a migration for a version nobody holds. The
first version bump will be the first one that matters.

## Consequences

**Cost now: one optional field.** It joins `TOPIC_KEY_ORDER`, the schema, the
`Topic` type and the CRDT adapter's data keys. Nothing emits it, so the
determinism, duality and round-trip gates are unaffected — and the serialiser's
key-order guard means a future implementor cannot forget to give it a position.

**Explicitly NOT built.** [ADR-0011](0011-built-for-the-author-first.md) says
the author comes first, and the author has not yet hit a case needing two homes
— one real 56-topic map, one relationship. Building the engine now would be
speculative machinery for an imagined consumer, which is rule 4.

**The trigger for building it**, so this is not left to drift: the author's own
maps produce a concept that genuinely needs two homes, or an agent-memory use
case materialises that the outline cannot serve. Either one, and this ADR is
already the design.

**The knowledge-store framing is a hypothesis, not a direction.** It is written
down here so it can be judged against evidence later rather than remembered as
having been obvious. The honest position: the argument is sound, the space is
crowded and hype-heavy, and what would make this defensible is not the insight
but having working implementations of the unglamorous parts — stable identity,
provenance, convergent merge, crash-safe persistence, a published schema — which
most projects in that space never build.
