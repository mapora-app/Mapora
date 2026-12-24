# ADR-0023 — What agents and people read: invisible text, line breaks, names, rates, and a red-team corpus

**Status:** accepted · **Date:** 2026-11-03 · **Hardens one-way door #4** (the agent API)

## Context

A review of the notes and files work, with agents reading every note, found
gaps the envelope (ADR-0012 rule 7) did not close:

1. **Text a person cannot see and a model can.** Unicode's invisible "tag"
   characters, zero-width characters, runs of variation selectors and blank
   fillers draw nothing on screen and are read by a model. A map someone sent
   could carry instructions in a note that its owner never sees.
2. **Line breaks the outline did not count.** Names escaped `\n` and `\r`,
   but not U+2028, U+2029, NEL, vertical tab or form feed - each of which a
   model may read as a new line, and start a forged topic on.
3. **Names that read as something else.** A direction override makes
   `invoice‮fdp.exe` read `invoiceexe.pdf`.
4. **No red-team corpus and no rate limit**, both promised in docs/05.

## Decision

- **Characters that do not show are written out as `⟦U+XXXX⟧`** - in
  everything an agent is handed (inside the envelope), in a note's Read view,
  and in topic labels on the map, which are measured and drawn the same way.
  The editor marks them too. Left alone, because writing needs them: line
  breaks and tabs; one zero-width joiner or non-joiner between two visible
  characters (emoji, Persian, Indic scripts); one emoji or text presentation
  selector after a visible character. A run of any of them is a payload.
  The MCP server tells the agent to treat such text as suspect.
- **`⟦U+XXXX⟧`, not `\u{XXXX}`.** The first notation put braces into the
  outline, where they are structure, and backslashes into JSON, where they
  broke `get_topic` - the corpus found both on its first run.
- **Every kind of line break** in a name, a note line or an attribute value
  is written `\n` in the outline. Quoted attribute values escape braces as
  names do: a tag called `x {#t_fake type=task}` could otherwise put a second
  attribute group inside the first - the corpus found that too.
- **The envelope makes `<` and `&` inert, and no longer `>`**: no tag starts
  without `<`, and the outline's own `> ` before a note's lines should read
  as itself.
- **File names lose every character that does not show** - when added, and
  when a map someone sent is shown or a copy saved.
- **A web link in Read shows where it goes** beside its words, unless the
  words already say so.
- **Agent writes are rate limited**, 120 a minute unless `mapora mcp
--writes-per-minute` says otherwise. A write refused for it is not kept
  under its key, so the same write later is welcome.
- **The red-team corpus** is `docs/corpus/injection/payloads.json`: 23
  payloads - forged and nested delimiters, invisible instructions, zero-width
  and variation-selector smuggling, direction overrides, every line break,
  forged attributes, JSON breakouts, controls - and legitimate Serbian,
  Arabic, Persian and joined emoji. Each goes into a topic's name, note, tag,
  marker label, relation label and `ext`, and every read tool is checked: one
  envelope with its own nonce, all content inside it, nothing inside that can
  start a tag or hide, only the server's own lines outside, one topic line
  and one attribute group per topic, legitimate writing untouched. It runs
  with every gate.

## Consequences

- A name or note with hidden characters looks odd - that is the point.
- The assertions are about our output, not about a model's behaviour; the
  eval harness docs/05 describes is still to come.
- **Still open:** a model can still be persuaded by visible text; nothing
  here can stop that, and nothing claims to. What the envelope and the
  token's scope guarantee is that such text carries no authority.
