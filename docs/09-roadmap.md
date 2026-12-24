# 09 — Roadmap

Each milestone has **exit criteria**. No work on M(n+1) until M(n)'s criteria
pass. That rule is the whole value of this document: without it, milestones
become labels applied retroactively to whatever got built.

No dates. My estimates at this distance are fiction, and a missed fictional date
produces either despair or corner-cutting on the one-way doors. Sequence and
exit criteria are real.

**M3 is the goal**, not a checkpoint. Everything after it is optional.

---

## M0 — Foundations

No product features. This milestone makes the next three safe, and it is the
one most projects skip.

### Work

- Repository, monorepo tooling, pinned toolchain, Windows CI.
- Package skeletons with the boundaries from [01](01-architecture.md) and the
  `dependency-cruiser` rules that enforce them.
- **All four one-way doors decided and written up as ADRs.**
- Format v0 spec and JSON Schema in `packages/schema`, including the reserved
  surfaces — `rules[]`, per-topic `rollup`, label vocabulary, binding references
  ([ADR-0009](adr/0009-rules-derived-vs-effect.md)).
- Topic identity scheme, property-tested.
- **Corpus**: my own `.mmap` library first, plus synthetic 1k/10k documents, the
  unicode set (Serbian included) and the adversarial set.
- **Spike: CRDT convergence fuzzer** against Loro, with the reciprocal-move case
  explicit. This is the gate on [ADR-0002](adr/0002-crdt-library.md).
- **Spike: `.mmap` structure** — unzip 20 real files, confirm the container
  layout and whether schemas ship inside, assess feature coverage. Write the
  observed structure up in my own words.
- The nine gates wired, each proven to bite once.

### Exit criteria

- [x] CI green on Windows from a clean checkout, with **every gate that has code
      to guard wired and proven to bite** — gates 1, 2, 3, 6 and 7. Amended from
      "all nine": gates 4 (migrations), 5 (crash safety), 8 (agent safety) and 9
      (performance) guard `persist`, `agent` and the renderer, which land in
      M1–M3. A gate cannot be proven against code that does not exist, and
      writing one now would mean writing it against an imagined consumer.
- [x] Convergence fuzzer built and green at 10⁵ operations; 10⁶ runs nightly via `pnpm gate:fuzz-long`
- [x] Format v0 schema published; determinism property test passing
- [ ] 20+ real `.mmap` files in the corpus, structure documented

---

## M1 — Walking skeleton

One narrow path, complete end to end. Thin by design: one topic type, one
layout, no styling.

> Open a **real** `.mmap` → render it → edit a topic → undo → save `.mapora` →
> export back out.

Narrow, but it validates the format, the model, the CRDT adapter, identity,
undo, persistence, the importer and the renderer _together_. Every later feature
widens a path that already works rather than adding a layer that has never run.

### Work

- [x] `convert`: `.mmap` **import** at structural fidelity. Export decided
      against - ADR-0016, resolving Q3. Identity preserved from OId, so a
      re-import is a sync. SmartRules quarantined per ADR-0010.
- **Fidelity scorer** — moved up from M3: it's a quality gate.
- [x] `core`: model, operations, undo, invariants, deterministic serialiser.
      Single `apply` mutation path returning exact inverses; invariant checker;
      actor- and session-scoped undo with rebasing. 58 tests.
- `crdt`: Loro adapter behind the port. No presence, no sync server, no leader
  election — those were deferred by [ADR-0011](adr/0011-built-for-the-author-first.md).
- [x] `persist`: container read/write (directory form), write-ahead journal,
      atomic commit, crash recovery, and **gate 5** — proven to bite against
      three deliberate protocol breaks. Resolves Q2.
- [x] `layout`: FOUR views on a shared index - left/right (default),
      tree-down, outline and radial. A view is just a layout function, so each
      inherits culling, hit testing and selection unchanged.

      NOT built, and deliberately: **Gantt**, because the author's own map has
      23 tasks carrying progress and priority but NO dates, so a date-based
      timeline would render empty. **Filtered views**, because hiding a topic
      whose children are kept needs a re-parenting rule that has not been
      decided. Both are layout work with no model risk once wanted. (Both
      built since: the Gantt chart below, and filters with saved views in
      ADR-0028 - a match is shown with the way to it, so nothing is ever
      re-parented.)

      Originally TWO engines on a shared index - left/right (the default) and
      radial. The roadmap assumed radial alone; building the renderer disproved
      it, since radial wastes 101x the area at 2,000 topics and is unreadable
      beyond a shallow map. See ADR-0017. Pure, with measurement injected. Gate 9's layout
      budgets green with 12× margin at 10k. **Incrementality deferred on
      evidence**, not skipped: a full recompute does not fit a 16 ms frame, but
      the edit-to-repaint budget includes rendering that does not exist yet, so
      the choice between incremental layout and dirty-region rendering belongs
      with the renderer. Measurements in [08](08-quality-gates.md).

- [x] `render` + `ui`: canvas renderer, spatial index, select, edit text, drag
      to move. `packages/ui` now exists - the `render <- ui <- apps` layer from
      [01](01-architecture.md) - created when the Tauri shell became the second
      host rather than ahead of need.

      Built: pan, zoom, select, keyboard, undo, and **two edge routings** -
      straight, and orthogonal with the turn placed in the gap between depth
      levels. Also **what the format already carried and nothing drew**: task
      priority, task progress, tag chips and labelled, directional relations.
      No format change was needed for any of it; see
      [02](02-document-model.md).

      **In-canvas editing** replaced the modal prompt: a real `<textarea>`
      over the label, positioned by `textBoxOf` - the function the renderer
      itself uses to place the label, so the two cannot drift (measured: within
      0.01px, before and after zooming with it open). Double-click, Enter or F2
      opens it; Ctrl+S mid-edit commits first, then saves.

      **Drag-to-move** re-parents onto any topic, into the slot under the
      pointer, in all four layouts. The geometry lives in `ui/src/drop.ts`,
      pure and tested against `apply` itself, with four deliberate breakages
      each caught. A topic cannot be offered its own subtree as a target;
      `apply`'s `cycle` error stays as the backstop.

      **The first-hour basics**, MindManager's keys: Enter adds a topic after
      the selection, Tab or Insert adds a child (last, as MindManager does),
      and either opens it for typing; F2, double-click or just typing renames;
      arrow keys move along the tree, mirrored on a map's left side; Space
      folds and unfolds, with a "+N" on the fold; Ctrl+C/X/V copy branches as
      an indented outline any app can read, and paste outlines from anywhere
      (but see "Rough edges" below: in a real browser they did nothing until
      it was found); Ctrl+Y and Ctrl+Shift+Z redo; and a map that has been
      saved once saves itself after a pause - never creating a folder nobody
      asked for.

      Building redo found that undo never could step back more than once - see
      [04](04-collaboration-and-crdt.md). And the shared chrome stylesheet
      hid a layout bug: with no notice to show, the map could shrink to 3px.

      **A topic's details, editable**: a panel beside the map - shown or
      hidden with Details, remembered - sets priority and progress, adds and
      removes tags (an existing tag by any capitalisation, a new one defined on
      the spot), toggles markers, and edits the note. Every change is one
      `view.run`, so Ctrl+Z on the map undoes it, autosave saves it and the
      CRDT carries it. The map now draws markers - flags, faces, symbols,
      arrows, drawn as paths so a red flag stays red whatever fonts the machine
      has - and a folded corner on a topic with a note.

      A map could not GET tags or markers before this: the vocabulary had no
      operations. Now `defineTag` and `defineMarker` set or remove one entry,
      and the CRDT keeps them one entry per id - see
      [02](02-document-model.md) and [04](04-collaboration-and-crdt.md).
      Markers offered by the app use MindManager's names for flags, faces and
      arrows, so flagging a topic in an imported map reuses the map's own flag.
      Notes edit as plain text; a note with bold or links says so and stays
      read-only until the user chooses to lose the formatting. A note being
      typed is committed before any save, so Ctrl+S mid-sentence saves the
      sentence.

      **Find and relations.** Ctrl+F searches names and notes, ignoring case
      and accents - "cekanju" finds "čekanju" - rings every match, and Enter
      or F3 steps through them in reading order. Typing goes only to matches
      already on screen; stepping to one inside a folded branch unfolds it, as
      one undoable step, because unfolding is an edit and a search should not
      leave branches open nobody asked for. Relations are made from the panel:
      Link to another topic, then click the other end - or reach it with the
      arrow keys and press Enter - and name it on the spot. The panel lists a
      topic's relations both ways, renames them, deletes them and follows them.

      Building it found a bug in carrying edits into the CRDT: several topics
      created in one batch - any paste of more than one line - could land in
      the CRDT in a different sibling order from the document, and the
      merge-state indicator said so. New topics were created in id order,
      which is random, and never re-placed. Every child of a changed parent is
      now placed in final order; a property test covers any batch of creates.

      **A toolbar**, in both shells: Undo, Redo, Topic, Subtopic, Link,
      Delete, Fold, Notes, Details, Find, zoom and Fit, with the layout and
      branch-style menus - every command also a key, which its tooltip names.
      Buttons grey out when they would do nothing. And the chrome went quiet:
      opening a .mmap no longer spreads its fidelity table across the top of
      the window - the report is on the map name's tooltip, and only an actual
      loss (topics or links skipped) is said, once, dismissibly. "Saved" goes
      by itself; the status line shows only what needs acting on.

      **Relations are selectable on the map**: a click on the label, or near
      the line, selects one - a label beats the topic under it, a topic beats
      the bare line passing behind it. Delete removes it; F2, Enter, a
      double-click or just typing renames it where it sits, in the same editor
      topics use; the panel shows its two ends, its name and a Delete. One
      geometry function, `relationLabelPlate`, places the plate for drawing,
      for clicking and for the editor.

      The perf gate then caught the paste fix above: placing every new topic
      cost a move per topic, and seeding 1k topics went from inside its
      150 ms budget to 157 ms. A parent whose children are all new needs no
      moves - they are created in final order - so seeding is back at ~89 ms
      (10k: 887 ms, from 2,453). A property test mixing creates, moves and
      deletes in one change then found two older bugs in the same bridge:
      swapping a topic with one inside it asked the CRDT for a cycle, and a
      topic moved out of a branch the same change deleted was deleted with
      it. Parents are now placed top-down, and deletes come last.

      **Counters and habit streaks**, as fields defined per map (format
      0.2.0, see [02](02-document-model.md)). In the panel: a counter with −,
      +, and a count you can type; a habit with "Done today", its streak in
      words, and the last two weeks to tick or untick. On the map, a chip per
      field - "Push-ups 19", "Run 3d" - green once today is ticked, and the box
      widens until every chip shows. Counting done on two devices adds up and
      ticked days merge as a set ([04](04-collaboration-and-crdt.md)). The
      streak is derived from the days, never stored.

      Building it found that tag ids minted from labels kept letters in any
      script, which the schema's id pattern rejects: a map with a tag
      "Na čekanju" did not validate. New ids are plain ASCII now.

      **Dragging, with a place to drop.** A topic dragged over another's
      middle outlines it - "under it", as its last subtopic; over its leading
      or trailing edge, a line in the gap - "just before" or "just after it",
      which is how siblings are reordered. The root and radial maps take
      subtopics only. Esc cancels. A selected relation has a handle where it
      leaves each box: drag one onto another topic and that end moves there;
      drop it anywhere else and it goes back.

      **Notes in Markdown** ([02](02-document-model.md#notes)): shown rendered,
      written as source with a bar for bold, italic, strikethrough, code,
      links, lists, checklists, headings and quotes, and Ctrl+B, Ctrl+I,
      Ctrl+K. A format applied from the bar undoes with Ctrl+Z like typing.
      Parsed with `marked` (MIT, no dependencies, pinned to a release two weeks
      old), its tokenizer only: the page is built from a fixed set of elements,
      never from HTML, so a note's raw HTML shows as text and runs nothing.

      Two bugs found on the way. An empty batch of operations was recorded as
      an undo step that undid nothing - dropping a link's end back on its own
      other end did it, and the next Ctrl+Z was spent on nothing. And a
      note's box, open only because the note was empty, swapped itself for
      the rendered note at the first pause in typing.

      **Rough edges, filed down** - a pass over what made the app feel
      unfinished in its first minute.

      - Fit stops at life size. Framing one topic in the whole window drew it
        up to 8x over, so a new map opened as one giant box. Small maps open
        at 100%, and the toolbar shows the zoom; clicking it goes back to 100%.
      - A map opens with its central topic selected, so the keys work before
        anything is clicked. Delete moves the selection to the next sibling -
        else the one before, else the parent - and undoing a new topic hands
        it to the topic it was added under. Both used to leave nothing
        selected and every key dead until a click.
      - **New map**, in both shells. The desktop shell opened a map over
        unsaved changes without asking; it asks now, as the browser build
        always did. Its Ctrl+Shift+S never reached Save as: with Shift held
        the key is "S", and it compared with "s".
      - **Every toolbar command has a key**: Ctrl+K links, Alt+N opens the
        note, Alt+Enter shows or hides the panel, Ctrl+= and Ctrl+- zoom,
        Ctrl+0 fits, Shift+Enter adds a topic before, and Alt+Up / Alt+Down
        move a topic along its siblings - the keys' version of dragging it.
        Ctrl+N, Ctrl+T and Ctrl+W are the browser's in a tab, so nothing is on
        them. The commands are written once (`ui/src/commands.ts`) and the
        toolbar, the menu and the sheet are drawn from them; a test checks that
        every key a tooltip names is the key that is bound.
      - **A right-click menu** on a topic, a link or the map, in place of the
        browser's own menu for a canvas, "Save image as…". It selects what it
        was opened on; Shift+F10 and the Menu key open it for the selection.
        Fold, Move up and Move down grey out where they would do nothing.
      - The strip of hints that sat over the map for good, naming a third of
        the keys, is gone. F1, Ctrl+/ or the toolbar's "?" opens a sheet of
        every key and gesture.

      Two bugs found on the way. **Ctrl+C, X and V on the map never worked in
      a real browser.** A browser raises clipboard events at the element
      holding the text selection, or at the body when there is none - and on
      a canvas there never is one - while the map listened on the canvas. The
      tests, and the browser check when they were built, dispatched events at
      the canvas by hand, so both passed. The map now listens on the document
      while it has the keyboard; checked with the browser's own copy and cut
      events, raised from the menu. And Alt+Enter reached the map's Enter as
      well as the panel's key and added a topic: the map's bare keys now
      ignore Alt and Ctrl chords, while AltGr still types.

      Not verified: Ctrl+C/X/V typed for real - the test browser's synthetic
      keys do not reach the clipboard commands, though the menu's Copy and Cut
      take the same path the keys do - and the menu's Paste, which needs
      permission to read the clipboard that the test browser's embedded pane
      refuses. Ctrl+V on the map needs no permission. The desktop shell's
      share of this is written but, as below, not compiled.

      **The map's tags, counters and markers, as a list** - "Manage…" beside
      each heading in the panel, or "Tags, counters and markers…" on the
      map's right-click menu. Rename a tag, counter or habit; give a tag
      another's name to merge the two; say what a marker means in this map (a
      red flag that means "Urgent"); change how often a habit is due; delete
      any of them from every topic at once. Each is one undo step, and the
      core's refusal to drop a definition still in use fixes the order: off
      every topic first, out of the map last. Two things ask twice, without a
      pop-up: a merge says what it will do and waits for a second Enter, and
      Delete on something in use says on how many topics and waits for a
      second click. Before this the panel could only add to the vocabulary - a
      typo in a tag was in the map for good. See [02](02-document-model.md).

      **Habits with any goal** - so many times a day, week, month or year
      (format 0.3.0, see [02](02-document-model.md)). Eight glasses of water a
      day is a tally with − and +, "Water 3/8" on the map, green once made;
      three gym days a week, or two calls home a month, count days in their
      period and keep "Done today". The goal is chosen when the habit is made
      and changed from the map's list, keeping every day ticked. A 0.2.0
      `perWeek` reads as `times` a week, unchanged until its goal is.

      A day ticked more than once needed the CRDT to count, not just keep a
      set: two devices each logging a glass must come back to two more, as
      counters do. A day's first tick stays in the day set; the rest are a
      counter per day. Clearing a day on one device beats adding to it on
      another, and the merge is the same on both.

      **Links between maps** ([ADR-0019](adr/0019-links-between-maps.md),
      format 0.4.0). A topic can open another map - or a web page - shown by a
      ↗ in its row: click it, press Ctrl+Enter, or Open in the panel or the
      menu, and **← Back** returns to the topic it came from. The link is set
      under "Opens" in the panel, typed or chosen with "Choose a map…", and is
      a path relative to the map's own folder, so maps that link to each other
      can move together. In the browser, links are followed inside one maps
      folder chosen once; the desktop shell has a command that opens only
      maps, written and not compiled. Checked in the browser end to end on two
      real maps in a real folder - set, saved, followed by a click and by
      Ctrl+Enter, Back - through the browser's private storage, since the test
      browser refuses pickers; choosing a map with a picker was not checked.

      **A linked map, shown in place** - the ▸ beside a map link's ↗,
      Ctrl+Shift+Enter, or the menu: its topics under the linking topic, after
      that topic's own, paler and dashed. Read only, and never merged: the map
      is read - its last complete save, nothing written - and grafted into a
      second document that is only laid out and drawn, so editing, undo,
      saving and merging still see this map alone. Selecting a shown topic
      shows its name and note in the panel with "Open there", which opens its
      map at it; folding it is a view's choice, kept here. Checked in the
      browser on two real maps: shown and hidden by click and by keys;
      Delete, typing, Tab and Enter on a shown topic do nothing; a save of the
      map holds none of it; your own edits and undo work beside it.

      Building it found the desktop shell taking a map's name from its whole
      path: it split paths on `/` only, and Windows writes `\`. The shell has
      never run, so it had never been seen.

      **Print, and save as PDF** - Ctrl+P, the toolbar's printer, or the
      map's menu. What prints is drawn for paper: the whole map rather than
      the part in the window, on white, nothing selected, fitted to one page
      and never enlarged past actual size, landscape when it is wider than
      tall. It is SVG made by the same drawing code as the screen, through a
      second surface (`render/src/svg.ts`), so a PDF from the print dialog
      zooms without blurring and its text - Serbian, Arabic - can be found
      and copied. No PDF writer of our own: it would have to embed fonts and
      shape text itself. Checked in the browser: the sheet's text, escaping
      of a topic named like markup, page orientation, and the page put back
      after printing; the dialog itself was not opened.

      **Pictures and attachments** ([ADR-0020](adr/0020-images-and-attachments.md),
      format 0.5.0). Drop files on a topic, paste them, or use the panel: the
      first picture is shown above the label, the rest are attached, and a
      paperclip in the row opens the list. The bytes are files in the map's
      `assets/`, named by their SHA-256 and checked on every read; they go in
      before the topic refers to them, a new map keeps them until its first
      save, and Save as takes them along. A picture is decided from its
      bytes - never SVG - and drawn decoded at three times its shown size; an
      attachment is never opened, only saved as a copy. Printing embeds the
      pictures. Checked in the browser on a real folder: drop, paste, save,
      reopen from disk and the picture drawn from it (by its pixels), resize
      both ways, remove and undo, a file changed on disk refused - which
      found the first version trusting a name already there, so re-adding the
      picture left it missing. "Save a copy" was not checked: the test
      browser refuses save dialogs.

      **Styling, boundaries, callouts and export**
      ([ADR-0024](adr/0024-styling-boundaries-callouts-export.md)). The
      topic's `style`, open since the first format, now has keys the app
      draws: fill, text colour, shape (rounded, square, capsule, underline,
      text only), bold - measured bold - and a branch colour its whole branch
      inherits; a boundary round a branch, rounded, square or wavy; a callout,
      a subtopic drawn as a remark on a dashed line. All set from the panel's
      Style section, undoable, kept through Clear style when the app does not
      draw them. Export as PNG, SVG, Markdown and OPML. Checked in the
      browser: each style, both boundaries and a callout drawn on one map,
      the panel's controls with Clear style and undo, and each export's
      output - a real PNG, the SVG with its boundary, the outlines.

      **Word, Excel, and an interactive web page**
      ([ADR-0025](adr/0025-word-excel-and-an-interactive-web-page.md)), from
      Export. Word: the map as headings by depth, with task lines, notes and
      pictures. Excel: an outline sheet that Excel folds, and a Gantt sheet
      with a column per day, bars painted done and to do, summary bars and
      milestones; dates are dates, and a name is never a formula. The web
      page is one file anyone can open offline: the map as the app draws it,
      to pan, zoom, fold, search and read notes in. Its security policy lets
      only its own viewer run and fetch nothing. Checked: the Office files
      open in python-docx and openpyxl (not in Word or Excel themselves);
      the page in a browser on a real map, including that the policy refuses
      an injected script, a fetch and an outside picture.

      **Notes in a pane of their own** ([ADR-0022](adr/0022-notes-pane-and-editor.md)),
      beside the map, with the details panel now optional and hidden until
      asked for. The editor is CodeMirror 6 with live preview: the Markdown is
      kept as typed, and away from the cursor the marks step aside, tasks are
      boxes, and pictures and files pasted or dropped in show where they were
      put - kept in `assets/` like any picture, named in the note as
      `asset:<sha256>`. Read renders it all, tables included. Checked in the
      browser: typing with lists continuing, a picture and a file pasted onto
      their own lines, the live preview, Read, and a save that kept both files
      and reopened from disk with the picture shown.

      **A Gantt chart** - Ctrl+G, the toolbar's Gantt, or the map's menu,
      in the map's place. The same topics in the map's order, folds and
      all; a bar from a task's start to its due date, both days counted in;
      a diamond for a task with one date; a bracket over what a dateless
      topic holds; arrows for what a task waits for (`blockedBy`), red when
      it starts before that is done. Drag a bar to move it, its ends to
      change its dates, across an empty row to give a topic dates, and from
      the circle at a selected bar's end onto another to make that one wait;
      ← → move a task a day and Shift+← → change its due date. The panel
      has the dates and "Waits for", and never offers a task that would
      make a circle. Every change is an ordinary edit: one undo, one save,
      the map and the chart the same document. No format change - the dates
      were in the format from the start; MindManager's task start and due
      dates now import too. Checked in the browser: every drag and key
      above, a circle refused, the panel's dates, printing the chart, and
      back to the map.

      **Labels fit their boxes**, in every script ([ADR-0018](adr/0018-labels-measured-with-real-fonts.md)).
      They used to run out of them: the layout planned wrapped lines the
      renderer never drew, the 7.2px-per-character estimate was wrong both
      ways, and every 8-character label got a two-line box from a rounding
      error. The app now measures with real fonts; one cached line breaker
      sizes the box and draws the lines; the font size is fixed and the box
      grows by a line.

- [~] `apps/desktop`: Tauri 2 shell on Windows. Written and reviewed, and
  **compiled on GitHub since 2026-11-07**, not on the development machine,
  whose Smart App Control refuses to execute Rust's unsigned build scripts
  (R13 in [10](10-risk-register.md)). `.github/workflows/desktop.yml` builds
  it by hand or for a `v*` tag: the first build compiled with no warnings and
  made a 4 MB NSIS installer. **Not yet run**: the installer is unsigned, so
  the same policy blocks it on the development machine. The workflow also
  makes an MSIX package for the Microsoft Store, which signs it
  ([ADR-0030](adr/0030-the-desktop-app-ships-through-the-microsoft-store.md)).
  It waits on the Partner Center identity and a first submission. The
  frontend, which is the part that could hold a design mistake, runs today
  in the dev harness.

      File associations cover `.mmap` ONLY. A `.mapora` container is a
      DIRECTORY - Q2 settled that, and ADR-0003 explains why - and Windows
      associates file extensions, not folders. So a saved map cannot be
      double-clicked. That is a real consequence of the container shape, not an
      oversight; the zip form deferred in Q2 would resolve it if it ever
      matters enough.

      The shell implements `FileStore` in Rust rather than using Tauri's `fs`
      plugin, because the commit protocol is built on `fsync` and the plugin
      cannot flush. Its file access is scoped to containers the user chose
      through a dialog, decided now rather than after M2 puts agents on the
      other side of that boundary.

- [x] `apps/web`: the same app in Edge, installable, offline - the way to RUN it
      while the shell cannot be compiled (R13). `pnpm web`, open
      `http://localhost:5190` in Edge, install it from the address bar; after that
      it starts from the Start menu with no server, and `.mmap` files open in it
      by double-click.

      Opening and saving are `MapSession` in `ui`, shared with the Tauri shell,
      so the two cannot drift; the browser part is pickers, a recent list kept
      as handles in IndexedDB, and a service worker that precaches the build.
      Saving writes a container through `BrowserFileStore`. What that gives up
      - no flush, so a power cut right after a save can lose it - is gate 5's
      to state, and does.

      Building it surfaced a start-up crash in the SHELL's frontend: MapView
      reports status from its constructor, and the title code read the view
      before it existed. The shell has never run, so it had never been seen.
      Fixed in both hosts.

      Someone with no maps yet is offered an example, also under Recent and at
      `#example`. It is built when opened (`example.ts`), so its dates are
      always around today. The README's pictures are of it.

- [x] `apps/cli`: fidelity, import, roundtrip, validate. No argument-parsing
      dependency - node:util parseArgs is built in. Runs straight from
      TypeScript because the codebase is erasable-syntax-only, enforced by the
      compiler rather than by habit.
      For people without the source it is built into one file, for npm as
      `mapora` (ADR-0042).

### Exit criteria

- [x] A real `.mmap` of mine opens, edits, saves, reopens identically -
      proven end to end by `mapora roundtrip` on the author's own 56-topic map
- [~] Round-trip and determinism property tests pass on the whole corpus. They
  pass, but the corpus is one real `.mmap` plus generated fixtures - not
  the 20+ files M0 asked for. Honest status: the tests are right, the
  corpus is thin.
- [x] Crash-injection suite passes (gate 5, proven against three protocol breaks)
- [x] 10k-node budgets met on Windows (gate 9: layout 17-26 ms, repaint 0.04 ms)
- [x] Fidelity baseline recorded for every corpus `.mmap` - 97.4% on the one
      real file there is, in [corpus/MMAP-STRUCTURE.md](corpus/MMAP-STRUCTURE.md)
- [x] Undo property test passes
- [x] Serbian and RTL text ROUND-TRIP correctly (gate 7, and the CLI test
      carries Serbian through import, edit, save and reopen) and RENDER
      correctly, checked on the canvas's own pixels: Serbian in both scripts
      (ćčšđž ĆČŠĐŽ, ћчшђж ЋЧШЂЖ љњџ), Arabic joined, mixed Arabic/Hebrew/digits
      in order, and an all-RTL label with its punctuation on the correct end.

      That last one needed a fix: a canvas takes the page's LTR base
      direction unless told otherwise. Every user string - topic label, tag
      chip, relation label - now gets its own, from its first strong
      character (`render/src/text.ts`), matching `dir="auto"` side by side.

      KNOWN GAP: JavaScript cannot read a character's Unicode bidi class, so
      the rule reconstructs it. Against the browser across all 297,331
      assigned code points it agrees on 98.56%, and on every right-to-left
      letter. The 4,278 it misjudges are symbols (Ⓐ), non-Latin digits,
      punctuation and 26 modifier letters, and they matter only as a label's
      FIRST strong character, ahead of letters running the other way. Closing
      it exactly needs Unicode's DerivedBidiClass table, not a better rule.

---

## M2 — Agent-native loop

The differentiator, built on a path that already works.

**Under way.** First slice built ([ADR-0021](adr/0021-two-writers-and-the-first-agent-tools.md)):
two writers on one map without lost work - every save writes its merge state
to a file of its own, so the app and an agent saving at once never replace
each other's, and the open app takes an agent's saves in within seconds;
random CRDT peers per session (the app had used `1` in every one); and the
agent toolset over MCP - outline, topic, `diff_since`, nested adds, updates,
moves, deletes, links, rolling back the session - under all eight contract
rules. Checked end to end in tests on a real CRDT: an agent builds a map, a
person renames one topic and moves another, `diff_since` reports exactly
those two and who made them, a write against the old rev is refused with
them, and the next one lands. A real `mapora mcp` process wrote to a real
folder over stdio. Not yet: comments, the Markdown projection's parser and
fuzzer, derived rules. (The red-team corpus came with
[ADR-0023](adr/0023-what-agents-and-people-read.md).)

**Suggest mode** ([ADR-0026](adr/0026-suggest-mode.md), format 0.6.0):
`mapora mcp ... --suggest` holds an agent's writes as proposals in the
map. The app shows them in a Suggestions pane - each part in words, with
Accept and Reject - and draws the topics a part would add where they would
go, pale and dashed. A part is accepted alone, against the map as it is
then: core replans what the agent asked, so what the person changed since
stays. A part needing another takes it along; rejecting one rejects what
needs it. Each is one undo step. Only a person settles a proposal - enforced
in core - and the agent learns how each part went from `diff_since` and
`get_proposals`. Checked in tests, with thirteen deliberate breaks caught,
and in the browser on the author's real map with an agent writing to the
same folder while the app had it open.

**Mirrors of GitHub and Linear** ([ADR-0027](adr/0027-mirrors-of-github-and-linear.md)):
`mapora sync <map> --github owner/repo --linear TEAM [--every 5]`
keeps a branch of the map showing a repository's milestones, issues and
pull requests, or a team's projects and issues - dates, progress, priority,
labels as tags, "blocked by" as Gantt arrows, a link to each. The source
owns what it shows; subtopics, notes and tags the person adds are kept. The
same issue stays one topic on every device. The open app says what a sync
changed. Read with `gh`'s own login and a Linear key, never written down.
Checked on a real repository; Linear only against recorded answers.

**Roll-ups, filters and saved views** ([ADR-0028](adr/0028-roll-ups-filters-and-views.md),
format 0.7.0). A parent's progress and dates are what its subtopics add up
to - derived at read time, never written over its own, drawn in an outlined
bar, shown in the panel beside its own value, on the Gantt chart and in the
exports, and handed to agents read only - with the `rollup` policy to use
its own, or leave a branch out of the totals. The filter bar
(Ctrl+Shift+F) shows topics by tag, marker, type, priority, progress or due
date, with the way to each match; roll-ups can count only what is shown; a
filter saves in the map as a named view. Roll-ups at 10k topics take ~6 ms,
inside M2's 16 ms budget. The rest of the derived engine - expressions,
completion labels - is still to come.

**Time tracking** ([ADR-0031](adr/0031-time-fields.md), format 0.8.0). A
time field beside counters and habits: a goal of so long a day, week, month
or year - or none - and minutes logged by day, with +15m, +30m and +1h, a
typed amount (`1h20`), or a timer that asks how long before it logs. Any
day of the last two weeks can be corrected. The map's chip says this period
against the goal ("Spanish 3h20/5h wk"); a branch shows the time under it
this week ("Σ 7h20 wk"); the filter finds topics behind on their goal or
timing; `get_topic` hands agents the totals, read only. Logs from two
devices on the same day add up. Not yet: logging time from an agent, and
time in the Word and Excel exports.

**The Today pane** (Alt+T, or Today in the toolbar; no format change). What
the map has on today, left of it: tasks late, due today and due in the next
week; every habit; every time field - each ticked, counted or timed from
there with the controls the topic panel has, and a name that goes to its
topic. What it lists is derived (`agenda` in core), in the map's own order;
a task's progress is the one the map shows, so a project is done when its
subtopics are. A task ticked there stays, struck through, until the pane is
shut. The toolbar button counts what is still to do today. Only the open
map: nothing yet across maps, and no reminders.

**Agents suggest unless I say otherwise**
([ADR-0032](adr/0032-direct-agent-writes-need-the-persons-say.md), tools
3.0.0). An agent with a shell, told nothing, had started `mapora mcp` itself
and written straight into a map: writing was the default. Now a server
started with no level suggests, and `--direct` is refused - at the start and
at every write - unless I allowed it for that map with `mapora agents <map>
--allow-direct`, which asks for me at a terminal and will not run for a
program. The allowance is a list in my profile, by folder and map id, never
in a map. A default and a stated line, not a wall: only running an agent
under another account would bind one that wants out.

**The map decides, and the app holds the switch**
([ADR-0033](adr/0033-the-map-decides-and-the-app-holds-the-switch.md), tools
3.1.0). An agent started with no level writes directly where I allowed the
map and suggests everywhere else, asked at every write. "Agents change this
map directly" in the desktop app's Suggestions pane switches it, behind a
dialog of Windows' own; the list moved to `%USERPROFILE%\.mapora` so the
Store app and the command line share it. Accepting is quicker: Accept all and
Reject all for everything waiting, ↑ ↓ Enter Delete in the list, and ✓ ✕ on
the map beside a selected topic with something waiting.

**The project's own map** - `mapora mcp --agent <name>` with no map serves
the one in the folder it starts in, or in its `docs` folder, so one
registration in Claude Code and one in Codex serve every project. Exactly
one map, never one further up, never through a link. `mapora new
<name>.mapora` makes an empty one for a project that has none.

**A map when I ask for one**
([ADR-0034](adr/0034-a-server-waits-for-a-map-and-makes-one-when-asked.md),
tools 3.2.0). In a project with no map the server waits, picks up one made
meanwhile without a restart, and offers `create_map`. Having said so once
with `mapora agents --new-maps --allow-direct`, I can ask an agent for a new
map it writes to directly. That covers only maps made that way, empty and
new.

**Documentation that knows when it is old**
([ADR-0035](adr/0035-topics-name-the-files-they-were-written-from.md), tools
3.3.0, format 0.9.0). A topic names the project's files it was written from.
`check_sources`, or `mapora check` in a terminal, lists the topics whose
files changed since they were last checked, so an update starts there and not
from the whole map. Agents can `search`. The app shows a topic's sources in
its details.

**Direct changes, reviewed**
([ADR-0036](adr/0036-direct-changes-are-recorded-to-review-and-undo.md), tools
3.4.0, format 0.10.0). What an agent changes directly is listed in the
Suggestions pane with what was there before, to keep or undo one by one or
all at once. An undo leaves whatever was changed since, and the agent learns
what was undone.

**One picture of many projects**
([ADR-0037](adr/0037-agents-read-linked-maps-the-person-chose.md), tools
3.5.0). An agent reads and searches the maps its own links to, so an overview
map ties the projects' maps together. I choose which, map by map, with
`mapora agents <map> --allow-linked`; a link alone opens nothing, and an agent
writes only to the map it works on.

**Agents make the overview**
([ADR-0038](adr/0038-agents-link-to-maps-the-person-lets-them-know-of.md), tools
3.6.0, format 0.11.0). I choose which maps agents know of, from those in a
folder, with `mapora agents --known-maps <folder>`. They link topics to those
and to nothing else, as suggestions or directly, whichever the map allows.

### Work

- Markdown projection with the declared lossless subset, plus its fuzzer.
- `agent`: MCP server over a local document; full read and write toolset.
- Contract rules: `baseRev`, idempotency keys, atomic batches, budgeted reads.
- Provenance throughout; session-scoped rollback.
- Per-agent permissions and suggest mode.
- Comment channel.
- Injection hardening with the red-team corpus in CI.
- Typed topics, marker legend, labelled relations.
- `diff_since(rev)`.
- **Derived rule engine** (pure, read-time): typed expression language with date
  and duration arithmetic, rollups with scope and policy, completion labels.

### Exit criteria

- [ ] An agent builds a map from a transcript, I restructure it by hand, and the
      agent picks up exactly that diff via `diff_since` and acts on it
- [ ] Markdown projection fuzzer passes on the lossless subset
- [ ] Red-team corpus assertions pass
- [x] Suggest mode: proposals rebase onto a changed document, accept per branch
      ([ADR-0026](adr/0026-suggest-mode.md))
- [ ] An agent session rolls back in one action
- [ ] Derived rules never write to authored fields, and stay inside the 16 ms budget at 10k nodes

---

## M3 — My daily driver · **the goal**

The milestone where it stops being a project and becomes the tool I use.
Dogfooding _is_ the acceptance test.

### Work

Layouts (tree, org, timeline) · styling and themes · tags and filters ·
formulas · outline view · **Gantt view** · `.xmind`, Freeplane, OPML, draw.io
converters · search · attachments and images · print and PDF export · full
keyboard operation · auto-update.

Plus **effect rules**: local single executor with idempotency keys, authoring
UI, static cycle analysis, dry-run, budgets, agent bindings, and **import
quarantine** ([ADR-0010](adr/0010-imported-rules-are-quarantined.md)).

### Exit criteria

- [ ] **It replaces MindManager for my daily work for one month**
- [ ] My whole `.mmap` library is migrated and I haven't needed to open MindManager
- [ ] Every command keyboard-reachable
- [ ] A hostile document's rules are quarantined, inert, resolving to no binding
- [ ] No effect rule executes twice for one triggering change

---

## Beyond M3 — optional, and only if I want to

Nothing here is planned. It exists so that none of it is accidentally foreclosed.

- **Write up the agent-security model publicly.** It needs nothing beyond M2
  being built.
- **What an open project wants next**, now that the source is open
  ([ADR-0039](adr/0039-the-source-is-open.md)): a contributor agreement, macOS
  and Linux builds, accessibility automation, an SBOM.

---

## Sequencing logic

Three choices worth defending, since each inverts a common instinct.

**Why M0 before anything visible.** All four one-way doors live in M0. Any of
them decided casually becomes a rewrite, and the cheapest moment to decide them
is before there is code to be consistent with.

**Why the agent loop (M2) before a good editor (M3).** The agent interface is the
whole reason to build this, and it constrains the data model. Polishing the
editor first means discovering in M3 that the model can't express what agents
need, with a renderer and UI already depending on it.

**Why the CRDT lands in M1 when there's no team.** Because _me plus an agent_ is
two concurrent writers, and because my laptop and desktop need to agree. The
server is deferred indefinitely; the model cannot be.
