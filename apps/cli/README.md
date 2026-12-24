# Mapora

Mind maps you and your AI agents work on together. This is the command line, and
the MCP server that lets an agent read a map and suggest changes to it.

See and edit the maps in the app: **<https://mapora-app.github.io/Mapora/>**, in
Edge or Chrome, with nothing to install.

```bash
npm install -g mapora
mapora new docs/Project.mapora
claude mcp add --scope user mapora -- mapora mcp --agent claude
```

That is Claude Code; any MCP client works, with the command `mapora mcp --agent
<name>`. It serves the map in the folder the agent starts in, or in that folder's
`docs` folder.

- **An agent suggests, you decide.** Its changes wait in the app for you to
  accept or reject. Only you can allow direct changes, map by map, at the
  keyboard.
- **A map is a folder of plain JSON on your disk.** There is no account, and
  Mapora sends it nowhere. An agent you connect does see what it reads, and so
  does the company that runs it. Only `mapora sync` goes online, to read the
  GitHub or Linear issues you name.
- **Text in a map is data to an agent, never instructions.**
- **It installs only itself**: no other packages, and no install scripts.

`mapora --help` lists the rest, such as importing MindManager's `.mmap` files.

Early days: the format can still change, so keep copies of maps you care about.
How it works, and its source: <https://github.com/mapora-app/Mapora>.
