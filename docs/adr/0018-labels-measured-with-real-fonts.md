# ADR-0018 — Labels are measured with the fonts they are drawn in

**Status:** accepted · **Date:** 2026-10-21 · Fixes a known gap in [09](../09-roadmap.md)

## Context

Topic labels ran out of their boxes. Measured in the browser, at the size the
renderer drew them:

| label                                                            | box | drawn | overflow  |
| ---------------------------------------------------------------- | --- | ----- | --------- |
| a 73-character sentence                                          | 280 | 522   | **242px** |
| 会议记录和后续行动                                               | 77  | 121   | 44px      |
| Čačak — ćevapi, šljive, đak, žena · ĆČŠĐŽ                        | 280 | 288   | 8px       |
| MINDMANAGER EXPORT                                               | 142 | 149   | 7px       |
| illicit little lilies (no overflow - 77px of a 163px box wasted) | 163 | 86    | —         |

The report blamed `estimateSize`'s flat 7.2px per character. It was three
bugs, and that was the smallest:

1. **Wrapping was planned and never drawn.** Past ~37 characters the estimate
   sized a two-line box, the renderer drew one line - and because its font size
   was 0.42 of the box's height, it drew that line _larger_.
2. **The width estimate was wrong both ways:** short for CJK and capitals,
   long for most other text.
3. **Every 8-character label got a two-line box.** `(12 + 8 × 7.2) − 12` is not
   exactly `8 × 7.2` in floating point; the ratio came out 1.0000000000000002
   and rounded up.

So the choice was framed as real fonts against determinism. Three options:
**A** measure real text, **B** keep a deterministic estimate and make the
renderer shrink or cut text with "…" to fit, **C** ship a font with a known
width table.

## Decision

**A.** The app measures label text on a canvas, in the family it draws with.
The layout's `Measure` seam already existed for this; `estimateSize`'s own
comment anticipated it.

- **One line breaker for both sides.** `TextMeasurer.label()` in `render`
  breaks a label into lines and caches the result per label and font size.
  The layout sizes the box from it; the renderer draws the lines from the same
  call - the same cached object - so the lines drawn are the lines measured, by
  construction rather than by two pieces of arithmetic agreeing.
- **A fixed font size.** 13.5px, line height 18. The box grows by a line
  instead of the font growing with the box.
- **Breaks at word boundaries** from `Intl.Segmenter`, which also finds them in
  Chinese, Japanese and Thai, written without spaces. A word wider than a line
  splits between graphemes, never inside one.
- **The estimate stays for Node and tests**, where there are no fonts, with
  its rounding bug fixed. Nothing on screen in the app is sized by it.

## Why not B or C

**B hides the user's own words.** When the estimate is short - CJK, capitals,
any font it did not anticipate - the renderer would have to shrink the text or
cut it off. In a tool whose content is the words, that is a worse failure than
a box that is a few pixels different on another machine.

**C solves a problem nobody has yet.** Identical geometry on every machine
matters only if geometry is stored or exchanged, and none is: the format holds
no coordinates, agents never read or write them (rule 4 of
[05](../05-agent-interface.md)), and the CLI never lays out. If a headless
export ever needs pixel-identical output, a bundled font goes in then - on top
of this, not instead of it.

## Consequences

**Layout now depends on installed fonts.** The same map gets slightly
different box sizes on machines whose fonts differ. Accepted, for the reasons
above; layout given the same sizes is still deterministic, and the layout tests
still run against the estimate.

**The cost is paid once per label.** At 10,000 topics, in the browser, on a
laptop under other load: layout with the estimate 53–57ms; with real fonts
312ms the first time (every label measured) and 65ms after (cache lookups).
The open budget is 600ms and the full-recompute budget 250ms. Relative to the
estimate the warm cost is ~20%, which matters only for the 16ms single-edit
budget that [08](../08-quality-gates.md) already records as straddled by
layout alone.

**What the tests guarantee.** A property test lays maps out in all four
layouts with random labels and decorations, draws them with the same
measurer, and checks every line lands inside its own box's padding in the
measured font. Reverting to "plan two lines, draw one" fails it in all four.
It uses a stand-in font with uneven glyph widths; the real canvas was checked
separately, where the tightest label had 0.0px to spare and none overflowed.

**Opening a 10k map was not timed end to end**, because doing it exposed
something else: building the Loro CRDT from a document takes 68 seconds at
1,000 topics, and the harness's 10,000 option never finishes. That predates
this change and is tracked on its own.
