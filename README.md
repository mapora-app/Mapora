# Mapora

An open, local-first mind mapping and planning tool, built so that you and your
AI agents work on the same map.

- **Your maps are folders on your disk.** Each holds plain JSON you can read
  without Mapora. No account, no server.
- **Agents are collaborators, on your terms.** They read a map as an outline and
  suggest changes for you to accept or reject. They change a map directly only
  where you allow it, and you can undo each change.
- **It opens MindManager files.** Import a `.mmap` and see what did and did not
  carry across.

![A map of a community garden plan, with two changes an agent suggests beside it, each with Accept and Reject](docs/images/suggestions.png)

**[Open this example](https://mapora-app.github.io/Mapora/#example)** in Edge or
Chrome, and change what you like.

> **Early days.** Mapora is built by one person, for their own daily use first.
> There is no release yet, and the format can still change, so keep copies of
> maps you care about. It is developed and tested on Windows only.

## What it does

- **Views:** left/right map, tree, radial, outline and Gantt chart
- **Topics:** tasks with dates, progress and priority, tags, markers, notes,
  images and attachments, links to other maps
- **Planning:** progress and dates that add up from subtopics, filters and saved
  views, habits, time tracking, and a Today pane
- **Exports:** Word, Excel, PDF, PNG, SVG, Markdown, OPML and an interactive web
  page
- **Mirrors:** GitHub and Linear issues as a branch of your map
- **Agents:** an MCP server for Claude Code, Codex and others

| What is on today                                                                                       | The same map as a timeline                               |
| ------------------------------------------------------------------------------------------------------ | -------------------------------------------------------- |
| ![Today: tasks due, a habit, time logged and what is coming up, beside the map](docs/images/today.png) | ![A Gantt chart of the same plan](docs/images/gantt.png) |

What is still missing is in the [roadmap](docs/09-roadmap.md).

## Try it

**[Open Mapora](https://mapora-app.github.io/Mapora/)** in Edge or Chrome on a
computer. There is nothing to install and no account. Your maps stay in folders
you choose on your disk: the page is not allowed to send anything elsewhere. The
browser can install it as an app, and after the first visit it works offline.

### Run it yourself

You need [Node 24](https://nodejs.org) and [pnpm 10](https://pnpm.io).

```bash
pnpm install
pnpm web
```

Then open <http://localhost:5190>.

There is a Windows desktop app in `apps/desktop`, but no signed build of it to
download yet.

## Let an agent in

With [Node](https://nodejs.org) 22 or later, install Mapora's command line and add
it to Claude Code:

```bash
npm install -g mapora
claude mcp add --scope user mapora -- mapora mcp --agent claude
```

Any other MCP client works too, with the command `mapora mcp --agent <name>`. It
serves the map in the folder the agent starts in, or in that folder's `docs`
folder. To make one for a project:

```bash
mapora new docs/Project.mapora
```

The agent's changes now arrive as suggestions, for you to accept or reject in the
app. To let agents change a map directly, or read the maps it links to, see:

```bash
mapora --help
```

**Map text is treated as data, never as instructions**, and permissions never
come from a map. How that works, and where it stops, is in
[Security](SECURITY.md) and [the agent interface](docs/05-agent-interface.md).

## How it is built

TypeScript throughout, with a pure engine shared by the app, the command line and
the tests. Maps merge with a CRDT ([Loro](https://loro.dev)), so you and an agent
can edit at the same time. The desktop shell is Tauri.

`pnpm gate:all` runs the types, the package boundaries, the licence check, the
tests and the performance budgets. The reasoning is written down:

- [Architecture](docs/01-architecture.md),
  [document model](docs/02-document-model.md) and
  [file format](docs/03-file-format.md)
- [Collaboration and CRDT](docs/04-collaboration-and-crdt.md)
- [Agent interface](docs/05-agent-interface.md)
- [Engineering constitution](docs/07-engineering-constitution.md) and the
  [quality gates](docs/08-quality-gates.md) that enforce it
- [Decision records](docs/adr/README.md): every choice that is hard to reverse
- The rest: [brief](docs/00-product-brief.md),
  [risks](docs/10-risk-register.md),
  [rules and automation](docs/11-rules-and-automation.md),
  [sources](docs/references.md)

Mapora is written with AI agents, under rules a machine enforces.

## Licence

The format, engine, importers, agent server and command line are Apache-2.0. The
renderer and the apps are AGPL-3.0. See [LICENSE](LICENSE) and
[why](docs/06-licensing.md).

Bug reports and ideas are welcome; pull requests are not taken yet. See
[CONTRIBUTING](CONTRIBUTING.md).

MindManager is a trademark of its owner. Mapora is not affiliated with it.
