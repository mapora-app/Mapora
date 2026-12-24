# 02 — Document model

## Topic

A map is a tree of **topics** plus a set of **relations** that may cross the
tree. Styling is separate from meaning, always.

```ts
interface Topic {
  id: TopicId; // opaque, globally unique, never reused
  parent: TopicId | null; // null only for the root
  order: FractionalIndex; // sibling ordering, coordination-free
  text: RichText; // runs, not a string
  type: TopicType; // semantic, agent-readable
  task?: TaskFields;
  tags: TagId[];
  markers: MarkerId[]; // resolved through the map's legend
  note?: RichText; // its text is Markdown - see "Notes" below
  link?: { href: string }; // another map, or a web page - see "Links" below
  image?: TopicImage; // a picture, shown above the label - see "Pictures and attachments"
  attachments?: Attachment[]; // files kept with the topic
  sources?: TopicSource[]; // the project's files it was written from - see "Sources"
  collapsed: boolean; // view state, travels with the document
  style?: StyleOverride; // presentation only; carries no meaning
  rollup: RollupPolicy; // 'inherit' | 'aggregate' | 'exclude' | 'leaf'
  provenance: Provenance;
  ext: Record<string, unknown>; // preserved verbatim; never dropped
}

type TopicType =
  'topic' | 'task' | 'decision' | 'question' | 'risk' | 'idea' | 'reference';
```

`ext` exists so that a file written by a newer version, or by a third-party
tool, survives a round trip through an older one. Dropping unknown fields is
the most common way an "open format" quietly stops being interoperable.
Preservation is a CI-enforced property test, not an intention.

## Identity: the part that must be right first

Requirements, all simultaneously:

- unique with **no coordination** (offline replicas create topics freely),
- **never reused** (a deleted topic's ID must not come back),
- stable across import, export, save and merge,
- short enough to appear in a Markdown projection and in agent conversation.

### Two-level identity

**Canonical ID** — opaque, 128 bits, base32-encoded, minted locally. This is
what the format, the CRDT and the agent API use. It is never parsed for meaning.

**Short alias** — a deterministic _derivation_ from the canonical ID: `t` plus
the shortest unambiguous base32 prefix within this document, minimum three
characters, lengthened on collision. Exactly git's short-hash model.

```
canonical  t_k7f3qm2xw9bd4npr8sv6ty
alias      t3q            -> t3qm if another topic collides
```

### Why not `{#t1}`, `{#t2}`

The sketch for the Markdown projection used sequential aliases, and they read
beautifully. They cannot be persisted, though: two replicas editing offline
would both mint `t7` for different topics, and the merge would be ambiguous
precisely when merging matters most. Any fix requires a coordinator, which
contradicts local-first.

Derived aliases keep the properties that made `t1` attractive — short, stable,
typable, human-readable — while converging without coordination, because every
replica computes them from identical state with the same pure function.

Sequential numbering stays available as a **display-only** convenience in the
UI (an outline can show 1, 1.1, 1.2). It never reaches the file, the API or the
projection. See [ADR-0008](adr/0008-topic-identity.md).

## Sibling order

Fractional indexing (`order`), not array position. Two replicas inserting
between the same pair of siblings produce different keys and both insertions
survive. Keys are rebalanced lazily, and rebalancing is an operation like any
other so it stays merge-safe.

## Relations

```ts
interface Relation {
  id: RelationId;
  from: TopicId;
  to: TopicId;
  label: RelationLabel; // 'depends-on' | 'blocks' | 'contradicts'
  // | 'relates-to' | 'duplicates' | custom string
  provenance: Provenance;
  ext: Record<string, unknown>;
}
```

A loose arrow drawn on a canvas carries meaning a human can see and an agent
cannot. Relations are therefore **always labelled**; the UI defaults the label
rather than allowing an unlabelled one, and `relates-to` is an explicit choice,
not an absence.

Geometry (waypoints, curvature) is style, stored separately, and agents never
write it.

Either end of a relation can be moved to another topic: `patchRelation` takes
`from` and `to` like any other key, and the reference invariant refuses an end
on a topic that does not exist.

## Notes

A note's text is **Markdown** - CommonMark with GitHub's strikethrough, task
lists and tables. An editor writes it as the source, in one run. A note
imported with formatted runs (bold, a link) is read as Markdown too: each run
in the marks for its formatting, so editing it loses nothing, and leaving it
unedited does not rewrite it.

Markdown allows raw HTML, and a note is text from a file someone sent you. A
reader that renders notes must therefore never render that HTML: Mapora
shows it as the text it is, follows only `http`, `https` and `mailto` links,
and never loads an image - a remote image would tell its server the note was
opened - showing a link to it instead.

The one exception is the map's own files. A note names one as
`asset:<sha256>` - a picture `![tiles.png](asset:…)`, any other file
`[Quote.pdf](asset:…)` - and it is a file in the container's `assets/`, kept
by every save like a topic's picture. Only an exact hash is a file; a
picture is shown from its own bytes, and a file is only ever saved as a copy.
See [ADR-0022](adr/0022-notes-pane-and-editor.md).

## Marker legend

Every map carries a legend, so icons mean something readable:

```ts
interface Legend {
  markers: Record<
    MarkerId,
    {
      label: string; // "Blocked"
      icon: IconRef; // red flag
      implies?: Partial<TaskFields>; // e.g. { blocked: true }
    }
  >;
}
```

`get_legend()` is part of the agent API. An agent reading a map learns that a
red flag means blocked, rather than guessing or ignoring it.

## Defining tags and markers

The map's vocabulary - `tags` and `legend.markers` - changes through two
operations, `defineTag` and `defineMarker`. Each sets one entry, or removes it
when given none; each inverts to the entry it replaced, so undo restores it
exactly, down to no field at all where there was none.

Removing a definition a topic still uses is refused. The reference invariant
would not catch the last marker: with no markers left, the legend has none to
check against, and a topic would point at nothing.

An app that defines a tag and puts it on a topic does both in one batch, so a
single undo takes back both - never a tag left defined by half an undo.

The same goes for changing the vocabulary across a whole map, which the app
does in one batch per action (`ui/src/vocabulary.ts`). Deleting a tag, marker
or field takes it off every topic first and removes the definition last - the
order the refusal above requires. Renaming is a new definition under the same
id, so no topic changes; a marker's shape comes from its icon or id, never its
label, so giving one a meaning of its own leaves it drawn the same. Renaming a
tag to another tag's name, in any capitals, merges the two: each topic carries
the surviving tag once, in the place of the old one. Fields do not merge -
two counts on one topic, or a counter and a habit, have no single sum - so a
field cannot take another's name.

Ids for new vocabulary are made from the label in plain lowercase ASCII,
because that is the id pattern the schema allows: accents come off ("Na
čekanju" becomes `na-cekanju`), and a label with no Latin letters gets `tag`,
`tag-2`… The label keeps its own text. An earlier version kept letters in any
script, and wrote maps the published schema rejects.

## Links (`link`, since 0.4.0)

A topic can lead somewhere else: **another map**, by a path relative to the
folder this map is in (`Health.mapora`, `../Work/Plan.mmap`), or a **web or
mail address**. Nothing else - not `file:`, not an absolute path - because a
map is a file someone may send you, and a link that could name anything on
the machine eventually would. The path is relative so a folder of maps that
link to each other keeps working wherever it goes.

A link is followed only when someone asks - a click on the topic's ↗, Ctrl+Enter,
Open - never by opening a map or reading one. A map link can also be shown in
place, its topics under the linking one, read-only and never part of this
map's document. See [ADR-0019](adr/0019-links-between-maps.md).

## Pictures and attachments (`image`, `attachments`, since 0.5.0)

A topic can show a **picture** - PNG, JPEG, GIF or WebP, decided from its
bytes, never SVG - and keep **attachments**, any files. The bytes are not in
the document: they are files in the container's `assets/`, each named by the
SHA-256 of its contents, and the topic refers to them by that name.

```ts
type TopicImage = {
  sha256: string;
  type: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
  width: number;
  height: number;
};
type Attachment = { name: string; sha256: string; type: string; size: number };
```

A picture's `width` and `height` are the size it is SHOWN at, so laying a
map out never waits for a picture to decode. An attachment's `name` is a
plain file name, never a path; the app never opens one - "Save a copy" is all
it does with it. Removing either takes it off the topic and leaves its file
in `assets/`. See [ADR-0020](adr/0020-images-and-attachments.md).

## Sources (`sources`, since 0.9.0)

A topic that documents a project can name the files it was written from, at
most 50, each with what it held when the topic was last checked against it:

```ts
type TopicSource = {
  path: string; // from the project's folder: 'packages/core/src/apply.ts'
  sha256: string; // of its contents, CRLF read as LF
  checkedAt: Instant;
};
```

Whether a file changed since is derived by reading it again, and never
stored. A path is a plain one inside the project - no drive, root or `..` -
and nothing opens it. See
[ADR-0035](adr/0035-topics-name-the-files-they-were-written-from.md).

## Direct changes, recorded (`written`, since 0.10.0)

What an agent changed directly stays on record until a person has kept or
undone it. Each part holds the change, as a proposal does, and what was there
before, taken from the map:

```ts
type Written = {
  by: ActorRef;
  at: Instant;
  session?: string;
  parts: {
    change: ProposedChange;
    before?: WrittenBefore; // gone once settled
    outcome?: 'kept' | 'undone';
    settledBy?: ActorRef;
    settledAt?: Instant;
  }[];
};
```

An undo is worked out from the kind of change against the map as it is, and
takes back only what is still as the agent left it. See
[ADR-0036](adr/0036-direct-changes-are-recorded-to-review-and-undo.md).

## Counters and habits (`fields`, since 0.2.0)

Kinds of information a map's topics can carry, defined once per map like tags:

```ts
type FieldDefinition =
  | { label: string; kind: 'counter' }
  | {
      label: string;
      kind: 'habit';
      times?: number; // since 0.3.0; 1 when absent
      per?: 'day' | 'week' | 'month' | 'year'; // since 0.3.0; 'day' when absent
      perWeek?: 1 | 2 | 3 | 4 | 5 | 6; // 0.2.0's spelling of `times` a week
    };

// on a topic, per field it carries:
type FieldValue = { count: number } | { done: PlainDate[] };
```

A counter is a whole number. A habit is the days it was ticked, ascending, a
day once per tick - and nothing else. Its goal is `times` a `per`: eight a
day, three a week, two a month. **A day's goal counts ticks; a longer
period's counts the days ticked in it** - water is eight glasses, the gym is
three days a week however many times on each. Weeks run Monday to Sunday;
months and years are calendar ones.

**The streak is derived, never stored** (`habitStreak` in core): periods in a
row that made the goal. A streak is alive while the current period is not
over: missing the last one ends it, not having made this one yet does not.
Storing the streak would be the rollup bug of docs/11 again - a derived value
that drifts from, or overwrites, what was authored.

A goal is written in its shortest form - `times` only when not one, `per`
only when not a day, nothing at all for once a day - so a plain daily habit
is still a 0.2.0 one. `perWeek` is how 0.2.0 said "`times` a week": still
read, never written, and never beside `times` or `per`; giving such a habit
a new goal writes it the 0.3.0 way.

`defineField` sets or removes one definition, like `defineTag`. Removing one a
topic carries is refused, and so is changing its kind while a topic carries
it; renaming is fine, and so is changing a habit's goal - the days ticked
stay, and only how the streak is counted from them changes. Values are set
with `patchTopic`.

### Time (since 0.8.0)

A third kind: time spent, with a goal of so long a period
([ADR-0031](adr/0031-time-fields.md)).

```ts
type FieldDefinition =
  | ...
  | {
      label: string;
      kind: 'time';
      minutes?: number; // the goal, a `per`; no goal when absent
      per?: 'day' | 'week' | 'month' | 'year'; // 'week' when absent
    };

type FieldValue =
  | ...
  | { logged: Record<PlainDate, number>; running?: Instant };
```

A time field is whole minutes by day - each above 0, a day with none not in
the log - and the instant its timer started, while it runs. **What a period
adds up to, whether it met the goal, and how many periods in a row did are
derived** (`timeSummary` in core), as a habit's streak is. A roll-up adds up
the time logged in a window - this week, in the app - under a topic, its own
included (`Rollup.minutes`).

## Task fields

```ts
interface TaskFields {
  start?: PlainDate; // no timezone; a deadline is a calendar day
  due?: PlainDate;
  duration?: Duration;
  progress?: Percent; // 0-100 integer
  owner?: ActorRef; // resolved against the workspace, never free text
  priority?: 1 | 2 | 3 | 4 | 5;
  blockedBy: TopicId[]; // IDs, not prose
  estimate?: Duration;
}
```

Two deliberate choices. Dates are **calendar dates**, not instants: a due date
of the 28th is the 28th in Belgrade and in San Francisco, and timezone-shifted
deadlines are a bug class we decline to own. And `owner` is a **reference**,
resolved against the workspace directory — never the literal text `@ana`,
which would be spoofable by anyone with edit access.

## Authored vs derived values

A hard separation, and the reason one whole class of MindManager complaint
cannot occur here.

- **Authored** values are written by a human, an agent or an importer. They live
  on the topic, as above.
- **Derived** values are computed at read time by derived rules — rollups,
  completion labels, badges, computed fields. They live in a **separate
  namespace** and are never persisted into authored fields.

```ts
interface DerivedView {
  topic: TopicId;
  rollup: Partial<TaskFields>; // aggregated, never written back
  label?: CompletionLabel;
  badges: BadgeId[];
  computed: Record<string, TypedValue>;
}
```

A parent topic therefore has both an authored `due` and, separately, a derived
rolled-up `due`. The UI can show either and marks which is which. MindManager's
rollup **deletes the parent's authored due date** — a documented, long-standing
complaint. Here that is not a bug to avoid but a state that cannot be
represented. See [11 – Rules & automation](11-rules-and-automation.md) and
[ADR-0009](adr/0009-rules-derived-vs-effect.md).

`rollup` on each topic controls participation: `aggregate` (roll children up),
`exclude` (this topic and its subtree do not contribute), `leaf` (contribute own
values, ignore children), `inherit` (default, follow the parent). This is the
"exclude a branch from rollup" capability MindManager users have an open feature
request for.

## Provenance

```ts
interface Provenance {
  createdBy: ActorRef; // human user or a specific agent identity
  createdAt: Instant;
  changedBy: ActorRef;
  changedAt: Instant;
  session?: SessionId; // lets one agent session be rolled back whole
}
```

`session` is what makes "undo everything that agent just did" a single action
rather than a manual cleanup.

## Invariants

Enforced in `core`, property-tested, and checked by `validate`:

1. Exactly one root; `parent === null` only for it.
2. **The parent graph is acyclic.** No topic is its own ancestor.
3. Every `parent`, `blockedBy`, relation endpoint and `markers` entry resolves.
4. No reuse of a `TopicId` within a document's history.
5. Sibling `order` keys are unique within a parent.
6. `progress` is an integer 0-100; `due >= start` when both are present.
   A field value belongs to a field the map defines, and is of its kind: a
   counter's `count` is whole, a habit's `done` days ascend, each once, and a
   time field's `logged` minutes are whole and above 0, by date.
7. Round trip: `parse(serialise(doc))` is structurally equal to `doc`.
8. Determinism: `serialise(doc)` is byte-identical across runs and platforms.
9. Unknown `ext` keys survive a parse/serialise cycle untouched.

Invariant 2 is the one concurrency can break — see
[04 – Collaboration & CRDT](04-collaboration-and-crdt.md). It is the reason the
CRDT choice is not a library preference.
