# ADR-0009 — Rules split into derived (pure) and effect (mutating)

**Status:** accepted · **Date:** 2026-10-20 · Touches **one-way door #1**

## Context

The product needs MindManager's SmartRules, rollups, formulas and completion
labels, and needs rules able to **run agents**. MindManager's model is
event–condition–action where effects are written into the map: formatting,
icons, tags, task priority and progress get baked in, and rule priority exists
to resolve the resulting conflicts.

Copying that model here breaks three things at once:

1. **CRDT convergence.** Every replica sees every change, so every replica would
   fire the rule and write the effect — N replicas, N writes, conflicting.
2. **Loops.** A rule that writes a field another rule triggers on produces
   unbounded cascades that sync across replicas and amplify.
3. **Staleness and cleanup.** Baked-in effects survive the rule that created
   them. Disabling a rule leaves its colours behind, and nobody can tell which
   formatting was authored and which was generated.

Separately, MindManager's own forums document a rollup that **deletes a
parent's authored due date**, which is the same root cause: a computation
writing into authored state.

## Decision

Two kinds of rule, with different machinery.

**`kind: "derived"`** — pure functions of document state, evaluated at read
time, writing nothing. Formatting, badges, completion labels, rollups, computed
fields. Derived values live in a **separate namespace** from authored values and
can never overwrite them.

**`kind: "effect"`** — mutating. Create or move topics, set authored fields,
call connectors, run agents. Requires a single executor, idempotency keys,
budgets, static cycle analysis and human authorisation.

> If it can be computed, derive it. Only mutate what cannot be derived.

Rules are **data in the document**, so they travel with the file and are
readable by agents and third-party tools. The `rules` array, the per-topic
`rollup` policy and the derived-value namespace are **reserved in schema v0**,
validated, even though execution lands in M2 and M3.

## Consequences

**Most of SmartRules becomes free of every hard problem above.** Formatting,
labels and rollups are derivable, so they need no executor, no convergence
story, no loop analysis and no cleanup. Rule priority stops being a race and
becomes the layering order of a deterministic fold, so "two rules conflict" has
a defined answer.

**Five of six documented MindManager rollup complaints are fixed structurally**
rather than by feature work — because rollup never writes, because `type` is
explicit data, because fields are typed, and because relations are first-class.

**Effect rules carry real cost**: leader election when hosted, idempotency keys
on every effect, authoring-time cycle analysis, dry-run, budgets. Accepted,
because the set of things that genuinely must mutate is small.

**The format surface is reserved early.** This is deliberate one-way-door
discipline: the schema is the irreversible part and is cheap now, while the
engine is reversible and can wait. The risk accepted is reserving a shape we
later want slightly different — mitigated by `ext` preservation and additive
minor versions.

**Rejected: rules as scripts.** A scripting language would be expressive and
would also be arbitrary code arriving inside documents, which makes
[ADR-0010](0010-imported-rules-are-quarantined.md) unenforceable and read-time
derivation impossible. The expression language is deliberately total and not
Turing-complete.

**Rejected: rules outside the document**, as app-level settings. Simpler and
safer, but rules would not travel with a shared map, which is most of their
value on a team — and it would put the data an agent needs to understand a map
somewhere the agent cannot see.
