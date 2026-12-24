# ADR-0033 — The map decides how an agent's changes land, and the app holds the switch

**Status:** accepted · **Date:** 2026-12-19 · **One-way door #4 (the agent API)** ·
amends [ADR-0032](0032-direct-agent-writes-need-the-persons-say.md)

## Context

ADR-0032 made direct writes something an agent never gets by default. It
also made them hard to get when the person wants them. Letting agents change
one map directly took two separate acts:

- `mapora agents <map> --allow-direct` at a terminal, with the word `allow`
  typed;
- and starting the agent with `--direct`. The author's own server is
  registered with `--suggest`, so allowing a map changed nothing until the
  registration was edited as well.

Accepting what agents suggested was slow too, one part at a time: a button
per part in the Suggestions pane, Accept all for one proposal, and the
right-click menu on the map. With twelve topics proposed, that is twelve
trips to the pane.

What the person wants is one decision per map: "on this map, agents just do
it", or "on this map, show me first". That decision should be made where the
map is open, and should take effect for agents already running.

## Decision

**With no level, the map decides, write by write.** `mapora mcp <map> --agent
<name>` with no level is a new level, `as-allowed`. Before each write it asks
the same question `--direct` asks: has the person allowed agents to change
this map directly? Yes, and the write is made. No, or a list that cannot be
read, and the write is held as a proposal. The answer is not kept, so
switching it on or off takes effect at a running agent's next write.

- `--suggest` still always suggests, and `--read-only` still reads. Each is a
  way for whoever starts the server to ask for less than the map allows.
- `--direct` keeps ADR-0032's meaning: it writes, and is refused - at the
  start and at every write - where the map is not allowed.
- The result says which happened: `proposed: p_...`, or `written: straight
into the map`. Agents at this level are offered `get_proposals`, and the
  write tools' descriptions say the person decides how each write lands.
- A direct write is planned against the map itself, not against the agent's
  own waiting parts, which are not in it.
- `undo_my_session` withdraws the session's waiting parts and undoes its
  direct edits. Undoing a direct edit is itself a direct write, so once the
  person takes the allowance back the edits stay, and the agent is told to
  hand them over (`refused: not-allowed`, nothing undone).

Tools 3.1.0. This is additive: no tool, argument or result changed shape.
Only a server started without a level behaves differently, and only on a map
the person allowed.

**The switch is in the desktop app's Suggestions pane**, as "Agents change
this map directly". It reads and writes the same list `mapora agents` uses.
The shell does the work and the page only asks it to:

- the page names a folder the person opened, and nothing else. The shell
  refuses any folder not opened in this session (the same check as for every
  file), and reads the map's id from the folder itself, not from the page;
- turning it on takes **Allow** in a dialog of Windows' own, which says what
  allowing means. Nothing drawn in the page, a map's own content included,
  can stand in for that click. Turning it off asks nobody, as before;
- a list that cannot be read is said as such and not written over;
- the pane reads the list again when a map is opened or saved somewhere
  new, and whenever the window comes back to the front, since the command
  line may have changed it meanwhile.

The browser build cannot reach the profile. Its pane says where the switch
is: the desktop app, or the command line.

**The list moves** to `%USERPROFILE%\.mapora\agents.json` on Windows. Writes
to AppData from the Store package go to a folder of the package's own
(ADR-0030), where the command line would never see them. The profile's own
folder is not redirected. Off Windows it stays `~/.config/mapora/`. No list
was ever written at the old path, so nothing moves with it.

**Accepting is quicker,** in three ways. Each is one `view.run`, so each is
one Ctrl+Z:

- **Accept all / Reject all** for everything waiting, across proposals and
  agents. Each part is accepted after what it needs, as before.
- **Keys in the list:** ↑ and ↓ (Home, End) go through the parts and show
  each one on the map. Enter accepts, Delete or Backspace rejects, and the
  next part comes up with the focus, so a review goes Enter, Enter, Delete,
  Enter.
- **On the map:** a selected topic with parts waiting on it gets a small bar
  beside it, with the agent's name and ✓ and ✕. The bar acts on all of that
  topic's parts, together with what they need. The pane does not have to be
  open. The bar moves with pan and zoom, and keeps out of the way while
  something is being typed, or a link drawn.

## What this is not

It is still not a wall (ADR-0032). An agent with a shell can edit the list.
Now it could also press the switch by driving the desktop app through
computer use, though not the dialog behind it without a click the person
would see. What changed is how easy it is for the person, not how hard it is
for an agent that means to get in.

A map that is allowed now gets direct writes from any agent the person
started without a level. That is the point of the switch. But it widens what
one allowance covers: it used to need `--direct` too. The switch's own text
says "agents", not one agent. ADR-0032's reasons against a per-agent list
still hold.

## Consequences

- An agent server registered with `--suggest` ignores the switch. To let the
  switch decide, register it with no level.
- **Checked:** in tests, the engine as allowed: it suggests with no say, with
  a no, with anything but a plain yes, and when the check throws. It writes
  where allowed and says so, and changes over at the next write, both ways.
  A direct write does not build on its own waiting parts, it is offered the
  proposal tools, and undoing works both ways while allowed but not after.
  The command line follows the list: another map's entry allows nothing,
  taken back it suggests, and an unreadable list means suggesting. The
  shell's list reader takes what the command line writes and refuses the
  same broken lists. The pane's helpers find every part about a topic, list
  them in order, and accept everything in one step. In the browser build,
  with two agents' proposals: the keys going down the list, Enter accepting
  and the focus moving on, Delete rejecting, ✓ on the map taking the parts it
  needed with it, Accept all and Ctrl+Z for each, and the switch drawn with
  a stand-in host, on and off.
- **Not checked:** the desktop shell has not been built or run here, since
  Smart App Control refuses Rust's build scripts on this machine (R13). The
  Windows dialog, the shell's commands and the moved list are built, and the
  shell's tests run, only on the Windows runner (`desktop.yml`, which now runs
  `cargo test` too). The dialog has not been seen by a person.
- **Not built:** keys to accept or reject from the map itself (the bar is
  mouse-only), and a list of what agents wrote directly to an allowed map
  since you last looked.
