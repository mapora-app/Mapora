# Contributing

**Bug reports and ideas are welcome** as issues. For a bug, say what you did,
what you expected and what happened. Please do not attach a private map: a small
one that shows the problem is better. Security problems go
[another way](SECURITY.md).

**Pull requests are not taken for now**, not even small ones. Merging outside
code needs a contributor licence agreement, which would keep the copyright in
one place so that the code can also be offered under other terms, and there is
none yet. [Why](docs/06-licensing.md#outside-contributions).

You are free to fork Mapora and change it under [its licences](LICENSE).

## Working on a copy

You need Node 24 and pnpm 10.

```bash
pnpm install
pnpm gate:all
pnpm fmt:check
```

`gate:all` runs everything CI does except the formatting check. What each gate
protects is in [the quality gates](docs/08-quality-gates.md), and the rules
behind them in [the constitution](docs/07-engineering-constitution.md).
