# ADR-0005 — Tauri 2 as the desktop shell

**Status:** accepted · **Date:** 2026-10-20

## Context

The product is local-first with a web UI, and needs real desktop integration:
file associations for `.mapora` and `.mmap`, native file dialogs, offline
operation, auto-update. A browser-only build cannot own file associations, and
the File System Access API is Chromium-only, which weakens "no lock-in" to a
slogan.

## Decision

One web UI codebase, packaged for desktop with **Tauri 2**. A browser build
follows after M3.

## Consequences

**Good:** installers around 8–15 MB rather than 100+ MB. No Node runtime shipped,
so a smaller CVE surface to patch. Native file access and file associations.
On **Windows** — where MindManager refugees are — Tauri uses WebView2, which is
Chromium, so rendering is consistent on the platform that matters most.

**The cost:** three webview engines instead of one. WebView2 on Windows, WebKit
on macOS, **WebKitGTK on Linux**, which is the weakest canvas target. This is
risk R3, and it is why the M1 exit criteria require the performance budgets to
be met **in all three webviews** — not on the development machine. The renderer
architecture is fixed only after that benchmark.

**Rejected: Electron.** Identical Chromium everywhere would remove R3 entirely
and is the faster path for a canvas-heavy editor. We traded that for installer
size, memory, and not shipping a Node runtime — accepting a named, scheduled
benchmark as the price. If R3's spike fails and tuning does not recover it,
revisiting this ADR is the correct response rather than fighting WebKitGTK
indefinitely.

**Rejected: web-only first.** Fastest to a shareable link, but File System
Access is Chromium-only, file associations are impossible, and desktop becomes a
retrofit of the shell that the whole local-first story depends on.
