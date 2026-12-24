# `.mmap` structure, observed

Written from direct inspection of a real file, in my own words. No
Mindjet/Corel schema is reproduced here or committed — see
[PROVENANCE](PROVENANCE.md) rule 2.

Resolves risk R4 and open question Q2. Every secondary-source claim the
[references](../references.md) recorded turned out to be correct.

## Container

A plain zip. Observed entries:

| Entry                            | Notes                                   |
| -------------------------------- | --------------------------------------- |
| `Document.xml`                   | the whole map; 71 KB for a 56-topic map |
| `xsd/MindManagerApplication.xsd` | 179 KB — the big one                    |
| `xsd/MindManagerCore.xsd`        |                                         |
| `xsd/MindManagerPrimitive.xsd`   |                                         |
| `xsd/MindManagerDelta.xsd`       |                                         |
| `bin/`                           | embedded objects; empty in this file    |
| `Preview.png`                    | thumbnail                               |

**The schemas ship inside every file.** This is the single most useful finding
of M0: the importer is schema-driven rather than reverse-engineered, and a file
written by a version we have never seen arrives carrying its own contract.

## Identification

The writing application is named in a processing instruction rather than an
element:

```xml
<?xml-client name="MindManager" version="20.0.329" platform="Windows"?>
```

Namespaces are versioned `2003` across Application, Core, Primitive and Delta.

## Identity: a gift for migration fidelity

Topics carry an `OId` attribute holding **base64 of 16 bytes** — a 128-bit
opaque identifier, which is exactly the shape of our own canonical id
([ADR-0008](../adr/0008-topic-identity.md)).

So an import can map `OId` straight onto `topicIdFromBytes(base64Decode(OId))`
and **preserve identity exactly**. Re-importing an updated `.mmap` then
recognises topics it has seen before, which turns a one-shot conversion into a
repeatable sync. That was not expected, and it is worth building for.

## What a real map actually contains

From one personal map, 56 topics:

| Feature                                                                                         | Count              | Maps to                            |
| ----------------------------------------------------------------------------------------------- | ------------------ | ---------------------------------- |
| `Topic` / `SubTopics`                                                                           | 56 / 22            | the topic tree                     |
| `Task`, `TaskPriority`, `TaskPercentage`                                                        | 25 / 5 / 5         | `TaskFields`                       |
| `IconMarker`, `OneStockIcon`                                                                    | 24 / 22            | `markers` plus a legend entry each |
| `Collapsed`                                                                                     | 22                 | `collapsed`                        |
| `Font`, `Color`, `EffectGroup`                                                                  | many               | `style` — presentation, no meaning |
| `Relationship`                                                                                  | 1                  | a labelled relation                |
| **`RuleId`, `TriggerGroup`, `TriggerType`, `EffectType`, `ConditionalFormattingSettingsGroup`** | 6 / 4 / 4 / 11 / 6 | **SmartRules**                     |

Absent from this file, so untested so far: notes, hyperlinks, attachments,
boundaries, floating topics, callouts, resources, and task dates.

## Fidelity baseline

First real import, on the author's own 56-topic map. Run it yourself with:

```bash
CP_MMAP_SAMPLE="path/to/map.mmap" pnpm test
```

```
topics: 56
score:  97.4%

feature              found  imported
  topics                56        56
  tasks                 23        23
  collapsed state        0         0
  fill colour            6         6
  marker legend         24        22
  relations              2         2
  smart rules            5         4

rules quarantined: 4 - present, visible, inert

not imported:
  ap:ConditionalFormattingSettingsGroup x6, ap:PreviousEffectsGroup x6,
  ap:EffectGroup x6, ap:Id x6, ap:EffectType x6, ap:RuleId x6,
  ap:Offset x4, cor:Custom x1
```

Reading it honestly:

- **`collapsed state 0` is correct, not a miss.** All 22 `ap:Collapsed` elements
  in the file carry `Collapsed="false"`. Worth checking before treating a zero
  as a bug - the first reading of this table was wrong.
- **The unimported list is the baked-in effects of the SmartRules**, which are
  quarantined rather than run, so their cached formatting is deliberately not
  carried across. `ap:Offset` is connector geometry, which is style.
- **Two markers of 24 have no stock icon** - custom images, not imported.

Three real bugs came out of running against this file rather than the fixture:
relation ids built with the topic prefix (the schema caught it), `ap:Collapsed`
read as a direct child when it lives inside `ap:TopicViewGroup` as an attribute,
and - the worst - a "understood" container whose contents were skipped without
being counted, which is the silent dropping the design forbids.

## Two consequences for the plan

**SmartRules are not hypothetical.** A real personal map uses six of them. That
makes [ADR-0010](../adr/0010-imported-rules-are-quarantined.md)'s quarantine
immediately load-bearing rather than defensive, and the fidelity scorer must
report "rules quarantined: 6" rather than silently dropping them.

**Task fields here are progress and priority, not dates.** The map tracks _how
far along_ and _how important_, with no scheduling at all. Worth remembering
before building a Gantt view on the assumption that task means date.
