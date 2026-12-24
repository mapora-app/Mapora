# ADR-0041 — The web app opens from a link

**Status:** accepted · **Date:** 2026-12-24 · **Touches no one-way door**

## Context

Trying Mapora took Node, pnpm, a copy of the source and a terminal. The desktop
app is not signed (R13). The web app is only files, and keeps maps in folders on
the person's own disk, so any static host can serve it, with no server of ours.

Serving it to others changes what has to hold. The page is given folders that
hold people's own files, and its next version reaches them without asking.

## Decision

**The web app is published with GitHub Pages, from this repository, at
<https://mapora-app.github.io/Mapora/>.**

- **A host of its own.** Folder permissions belong to the origin, scheme and
  host, not to a folder of a site: any page on the same host could use them. So
  the repository moved to an organisation, `mapora-app`, whose host serves
  Mapora and nothing else.
- **One build, wherever it is served.** Every address in it is relative, so the
  same files run at `http://localhost:5190/` and in a folder of a site. The
  manifest has no `id`: one is resolved against the origin, and `/` would claim
  a whole site. The app installed from `localhost` stays the same app, because
  the default is the address it starts at.
- **The browser holds it to its own files.** A content policy in the page lets
  it load from and connect to where it came from and nowhere else, so a map
  cannot be sent anywhere, by a bug or by a dependency. Only a link the person
  clicks leaves. The local build has it too.
- **Published by hand**, from the Actions tab and only from `main`, after the
  types and tests pass. The job that publishes runs none of our code, and the
  actions are pinned to exact commits.
- **Loro is loaded with `fetch`** (`apps/web/src/loro.ts`). Its ./browser build
  used a synchronous request, which does not reach a service worker, so offline
  the app came up blank. That was so for the local app as well.
- **The service worker asks the host first and always**, past the browser's own
  cache, and falls back on what it kept if the host fails or no longer has the
  file. Otherwise a visit just after an update could be a blank page.

## Consequences

- Edge or Chrome on a computer. Elsewhere it opens, and says it cannot save.
- **Whoever can publish can change what runs in people's browsers**, with the
  folders they allowed. That is this repository's owner and GitHub.
- **No other site may be published from `mapora-app`.** It would share the host,
  and with it the folders people allowed.
- Moving to another host later means people give their folders again.
- A page cannot set its own `frame-ancestors`, and GitHub Pages sets no headers.
  Browsers refuse file pickers to a page framed by another site.

## Checked

In a browser, served from a folder with GitHub's caching: opened, edited, saved,
reopened, every export, printing, offline with the server stopped, and an update
on the first visit after it. Requests and pictures from another site were
blocked. The browser used has no file pickers, so a private folder stood in for
the person's.

Then on GitHub Pages, in Chrome with an empty profile: opened, edited and saved,
then again with no network. A request to another site was blocked. Saving
to a folder chosen by hand, and opening it again, was then tried by a person.
