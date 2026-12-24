# The Microsoft Store package

Why the desktop app goes through the Store: [ADR-0030](../../../docs/adr/0030-the-desktop-app-ships-through-the-microsoft-store.md).

`.github/workflows/desktop.yml` builds the app, then `pack.ps1` turns it into
`Mapora_1.0.<run>.0_x64.msix`, uploaded as the run's **Mapora-msix**
artifact. GitHub serves it zipped, so unzip it before uploading. The package is
not signed and will not install by double-clicking: the Store signs it.

## Once

1. Register as an individual developer at
   [storedeveloper.microsoft.com](https://storedeveloper.microsoft.com) with a
   Microsoft account. It is free, and it asks for proof of identity.
2. In Partner Center, under **Apps and games**, make a new **MSIX or PWA app**
   and reserve the name **Mapora**.
3. Under **Product management > Product identity**, copy the three values
   into `AppxManifest.xml`:
   - `Package/Identity/Name` goes in `Identity Name`.
   - `Package/Identity/Publisher` goes in `Identity Publisher`.
   - `Package/Properties/PublisherDisplayName` goes in `<PublisherDisplayName>`.

   Until then the build warns, and Partner Center refuses the package.

## Each submission

1. Run **Desktop app** from the Actions tab, or push a `v*` tag. Each run
   numbers its package higher than the last, as the Store requires.
2. In Partner Center, start a submission:
   - **Pricing and availability:** visibility **Private audience**, with a
     customer group holding your own Microsoft account's address. Free.
   - **Properties:** category Productivity. Mapora collects no personal
     information.
   - **Age ratings:** the questionnaire. Mapora has no user-to-user
     communication or purchases.
   - **Packages:** the `.msix` from the run.
   - **Store listings:** a description and at least one screenshot.
   - **Submission options:** the restricted capability `runFullTrust` asks
     for a reason. Use this one: _Mapora is a desktop (Win32) app packaged
     as MSIX. It needs full trust to open and save the map folders the user
     chooses, anywhere on their disk._
3. Submit. Certification can take up to a few business days. Then install
   it from the Store link on the product's page; Smart App Control lets it
   run.
