# ADR-0010 — Imported rules are quarantined; only humans activate agent rules

**Status:** accepted · **Date:** 2026-10-20

## Context

Rules live in the document so they travel with a shared map. Rules can run
agents. Documents arrive from outside — emailed `.mmap` files, shared `.mapora`
files, a teammate's map, an import from a competitor's tool.

Put those three facts together and **opening a file means executing it**. That
is the macro virus, and we would be reinventing it in 2026 with an agent on the
other end instead of a VBA interpreter — which is strictly worse, because the
agent holds credentials to Jira, Teams and SharePoint.

The attack needs no sophistication:

1. Attacker sends a `.mapora` with an effect rule triggering on `document.opened`.
2. The rule invokes an agent binding and includes a payload in a topic note.
3. Victim opens the file. The agent reads the note, which instructs it to
   exfiltrate every map it can reach.

A second, quieter path exists entirely inside a trusted document: an agent with
write access creates a rule that invokes a _higher_-privilege binding. One write,
and it has escalated.

## Decision

Four rules, all structural rather than advisory.

1. **Imported rules are inert.** Any rule arriving in a document from outside
   the current trust boundary is **quarantined**: present, visible, inspectable,
   and not executed. Activation is an explicit human act, per rule, after the
   rule's effects and bindings have been displayed.

2. **Bindings never travel.** An agent binding is a local identity with its own
   token and scope. A document carries only a binding _reference_. An imported
   rule referencing `ab_jira_sync` resolves to nothing until a human maps it to a
   real local binding, so a hostile document cannot name its way into
   credentials.

3. **Only humans activate rules containing `agent.run`.** Agents may propose
   rules as suggestions. Activation is always a human act. This closes the
   escalation path, and it holds even for an agent with full write access —
   because rule activation is not a document write.

4. **Content-triggered runs cap at suggest mode.** When the cause of a trigger
   is untrusted — a change by another actor, or an import — the run is capped at
   `suggest` regardless of the binding's privileges, so the worst case is a
   proposal a human rejects.

The trust boundary: changes authored by the local user in this workspace are
trusted. Everything else — imports, other actors, agent writes — is not.

## Consequences

**Friction, on purpose.** Sharing a map with rules requires the recipient to
activate them. We take that cost: the alternative is a file format with remote
code execution, and no amount of later hardening recovers from having shipped
that.

**The UI must make quarantine legible**, not a dialog people click through. It
shows what each rule triggers on, what it would do, which binding it wants, and
offers "activate", "activate as suggest-only" and "delete". A rule that cannot
be explained in one line to a non-technical user should not be activatable in
one click.

**Fidelity reporting must say so.** Importing a `.mmap` containing SmartRules
reports them as imported-but-inactive, in the fidelity score, so a migrating
team is never silently missing automation they depended on. "Rules quarantined:
7" is an honest migration result; silently dropping them is not, and silently
running them is worse.

**Gate:** the red-team corpus gains hostile documents — rules triggering on
open, rules referencing privileged binding names, agent-authored rules that
invoke bindings, and rules whose names and descriptions are themselves injection
payloads. CI asserts that none executes and that none resolves to a real
binding.
