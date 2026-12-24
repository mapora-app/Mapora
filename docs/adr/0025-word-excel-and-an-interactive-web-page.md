# ADR-0025 — Word, Excel, and the map as an interactive web page

**Status:** accepted · **Date:** 2026-11-03 · **Touches no one-way door**

## Context

MindManager exports a map to Word, to Excel, and to an interactive HTML
page that anyone can open in a browser without MindManager. People who
leave MindManager expect all three, and a Gantt chart that comes out of
Excel looking like a Gantt chart. ADR-0024 left Word and Excel unbuilt.

## Decision

**Word and Excel are written as Office Open XML by hand**, zipped with
fflate, which already reads `.mmap`. No library: the ones that write both
are large, and a document of headings and a workbook of plain cells are a
few hundred lines each. They live in `convert` (Apache-2.0, pure), so the
CLI and agents can use them too.

- **Word** (`toDocx`): the central topic is the title; topics down to the
  sixth level are Heading 1 to 6, so Word's navigation pane and a table of
  contents show the map's outline; deeper topics are bullets. Under each:
  a task line (start, due, how much is done, what it waits for), the note
  (bold, italic, code and lists kept; a link as its words followed by its
  address), and the topic's picture - PNG, JPEG and GIF at their shown size,
  at most 600px wide. Word cannot show WebP, so the document says a picture
  was there.
- **Excel** (`toXlsx`), two sheets:
  - **Outline**: every topic, folded ones too, numbered 1, 1.1, 1.1.1, with
    type, priority, done, start, due, tags and note. Rows are grouped with
    Excel's outline levels, so Excel folds the branches. Dates are dates
    and done is a percentage, never text. A filter on the headings, which
    stay in view.
  - **Gantt**: the rows the app's chart shows (`ganttRows`, moved from `ui`
    to `core` so the chart and the export read tasks the same way), with
    start, due, days, done and what each waits for, then one narrow column
    per day: months and days as headings, weekends shaded, the done part of
    a bar darker, a summary bar over what a dateless topic holds, ◆ on a
    milestone. Names and dates stay in view. At most 400 days.
  - Exported from the chart, the workbook opens on the Gantt sheet.
  - **A name is never a formula.** Every text goes in as an inline string:
    a topic named `=HYPERLINK(...)` is that text in Excel, never a link or a
    calculation.

**The interactive web page** (`interactiveHtml`, in `ui`) is one `.html`
file holding the map, its pictures and a viewer. The viewer draws the map
with the app's own layout and renderer, so the page looks like the map.
It lets you pan, zoom, and fold and unfold - by a fold count, a double
click, or Fold all and Unfold all. Find works as the app's find does,
accents ignored. Click a topic for its note in a side panel: Markdown,
pictures and web links. Light or dark follows the system. It opens from
a file, offline, in any current browser.

- The viewer (`ui/src/viewer/viewer.ts`) is a build of its own: a Vite
  plugin (`ui/viewer-plugin.ts`) bundles it into a virtual module the apps
  import as text, about 90KB, which every page carries inline.
- **A page sent to people is built to be safe to open.**
  - Its content security policy lets exactly one script run - the viewer,
    named by its hash - with the style block also named by hash, pictures
    only from `data:`, and nothing fetched (`default-src 'none'`). Checked
    in a browser: an injected script, a fetch and an outside picture were
    all refused.
  - The map goes in as JSON data, with every `<` escaped, never as markup.
    The viewer builds the page with DOM calls and shows notes through the
    app's own safe Markdown renderer.
  - The viewer's code cannot end its own element: `</script` and `<!--`
    become `<\/script` and `\x3C!--`. That `<!--` is real: the Markdown
    parser's pattern for an HTML comment holds one. The two forms mean the
    same in a string, a template and a pattern, the only places a minified
    script can hold either.
  - What the page does not need stays out: provenance (who or which agent
    wrote what), `ext`, rules, bindings, transclusions, attachment lists,
    and links that are not web or mail - paths into the person's own maps.
    A picture goes in only if its bytes are a picture, whatever it was
    called. Files linked in notes are named, not included.

## Consequences

- No format change.
- `vite` is a dev dependency of `ui`, for the plugin. The dependency gate
  accepts `virtual:` imports, and the viewer's entry as a module nothing
  imports.
- A page weighs about 100KB, plus its pictures in base64, which is a third
  larger than the files.
- **Checked:** both Office files open in python-docx and openpyxl, and the
  tests read their XML. They have not been opened in Word or Excel
  themselves. The page was checked in a browser on a real map: drawing,
  pictures, the note panel, find, folding, panning, zooming, dark mode and
  the policy.
- **Not built:** dependency arrows in Excel, which a sheet has no way to
  draw; a branch exported alone; the Gantt chart in the web page;
  attachments inside the page; and editing anything in it.
