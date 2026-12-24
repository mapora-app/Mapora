# ADR-0030 — The desktop app ships through the Microsoft Store

**Status:** accepted · **Date:** 2026-11-07 · **Touches no one-way door**

## Context

Smart App Control, on by default on new Windows 11 installs and on the
author's laptop, refuses to run unsigned programs (R13 in
[10](../10-risk-register.md)). The desktop app has been built on GitHub since
2026-11-07, but its installer is unsigned, so it does not run where it is
meant to. There is no way to allow one program, and the author has chosen
to leave Smart App Control on.

The ways to get a signature:

- **Azure Artifact Signing** (formerly Trusted Signing) verifies individuals
  only in the US and Canada, and organisations only in a list of countries.
- **A certificate from a certificate authority** costs a few hundred euros a
  year, needs a hardware key or a cloud signing service, and a new
  certificate still has no reputation behind it.
- **The Microsoft Store**: registering as an individual developer has been
  free since September 2025. The Store signs every package it publishes, and
  Smart App Control trusts what comes from the Store.

## Decision

**The desktop app reaches Windows through the Microsoft Store, as an MSIX
package.** The unsigned installer is still built beside it, for machines
where Smart App Control is off.

- **Packaged by hand, not by Tauri**, which has no MSIX target.
  `apps/desktop/msix/AppxManifest.xml` describes the package and `pack.ps1`
  lays out the release `Mapora.exe` and the tile icons. makeappx from the
  Windows SDK then packs them, in `.github/workflows/desktop.yml`. The script
  refuses to pack an app that needs the Visual C++ runtime installed beside
  it, because the package carries nothing else.
- **Full trust** (`runFullTrust`): Mapora is an ordinary desktop program that
  opens and saves map folders wherever the person keeps them, not a
  sandboxed app. The Store asks why at submission; that sentence is the
  answer.
- **The package identity is committed in the manifest.** Partner Center
  issues the identity name, the publisher and its display name. None of them
  is secret: every installed package shows them.
- **Version `1.0.<run number>.0`**, from the workflow's run number. The Store
  wants each submission numbered higher than the last and rejects a first
  part of 0. The app's own version stays 0.0.0 until there is a release.
- **Private audience**: the listing is visible only to people on a list,
  the author at first.
- **The `.mmap` association** is declared as the installer declares it.
  Windows passes the path as the first argument, which the shell already
  reads.

## Consequences

- An unsigned MSIX package cannot be installed by double-clicking it, so the
  Store is also how a build is tried. Each change reaches the laptop through
  a submission, and certification can take days. Day-to-day work stays in
  the web app and the dev harness, as before.
- A packaged app's writes to AppData go to a folder of the package's own, so
  the WebView's storage (recent maps, settings) belongs to the Store app and
  is removed with it. It is not shared with an installer-installed copy. Map
  folders the person picks are read and written directly.
- Microsoft holds the signature. If the Store refuses the app or the account
  is closed, the Store route stops, but the web app and the unsigned
  installer stay.
- Not done yet: taskbar icons without a plate (sized `targetsize` images and
  a `resources.pri`) and a wide tile. Windows draws Tauri's square icons on
  the accent colour until then.
- The name must be free in the Store too.
