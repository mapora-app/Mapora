# ADR-0024 — Styling, boundaries, callouts, and export

**Status:** accepted · **Date:** 2026-11-03 · **Touches one-way door #1** (what `style` holds)

## Context

A MindManager user expects to colour and shape topics, draw a boundary
round a branch, hang a callout off a topic, and get a map out as a picture or
an outline. The format has had `style` from the start - "presentation only;
carries no meaning", open, preserved, never drawn - and the importer already
put MindManager's fill colours there.

## Decision

**`style` gets a vocabulary the app draws**, and stays open: keys it does
not know are kept untouched, by every edit and by Clear style.

```
style: {
  fill: '#dbeafe',                                  // the box
  text: '#1f1d1a',                                  // the name; chosen for contrast when absent
  shape: 'capsule',                                 // rounded | rectangle | capsule | underline | none
  bold: true,
  branch: '#dc2626',                                // the line to this topic and everything under it
  boundary: { shape: 'wavy', colour: '#2563eb' },   // rounded | rectangle | wavy
  callout: true,                                    // a remark on its parent
}
```

- **A colour is `#rgb` or `#rrggbb`**, read as nothing else - it reaches a
  canvas and an SVG. MindManager's `AARRGGBB` is converted on import, and
  read if found. The panel offers a palette, light colours to fill and strong
  ones to draw with.
- **A branch colour is inherited** by everything under the topic that sets
  it, as in MindManager: colour a main branch, and its whole branch follows.
- **Bold is measured bold**: the text measurer takes the weight, so a bold
  name's box fits it.
- **A boundary** goes round its topic and every topic shown under it, behind
  lines and boxes, padded by 5px - under half the 12px between siblings, so
  neighbouring boundaries do not touch. One inside another is sized first, and
  the outer one goes round it.
- **A callout stays a subtopic** of the topic it remarks on. Every layout
  already makes room for subtopics, so a callout never overlaps anything; it
  is drawn as a remark - a soft fill of its own, joined by a dashed line
  instead of a branch. A free-floating callout placed above its topic would
  have needed the layout engine to make room, in all six layouts.
- **Agents do not write `style`** (ADR-0012 rule 4); the outline does not
  show it.

**Export** - Export in the toolbar, and in the map's right-click menu:

- **PNG**: the whole map at twice actual size, on white, pictures included -
  smaller where a canvas that large would be refused.
- **SVG**: the print drawing (ADR on print, `render/src/svg.ts`), sharp at any
  size, pictures inline.
- **Markdown** and **OPML** (`convert`, Apache-2.0): the tree, names, notes,
  tasks with whether they are done, and web and mail links. Lossy by nature:
  an outline has no relations, markers, styles or files.
- PDF stays print's "Save as PDF". `.mmap` export stays declined (ADR-0016).

## Consequences

- No format version change: `style` was always open, and a reader that does
  not draw it loses nothing.
- **Not built:** boundaries and callouts from `.mmap` files (the corpus has
  neither), a callout floating free of the layout, a boundary's label, fonts
  and font sizes per topic, styles for the whole map (themes), and export to
  Word, Excel or images of a single branch.
