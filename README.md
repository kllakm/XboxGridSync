# Xbox Grid Sync

> **Automated high-resolution 1:1 artwork sync, handheld-friendly fullscreen UI, and background Update Shield for the Xbox PC App.**

[![Platform](https://img.shields.io/badge/Platform-Windows%2010%20%7C%2011-0078D4?style=flat&logo=windows)](https://microsoft.com/windows)
[![Handheld Ready](https://img.shields.io/badge/Handheld-ROG%20Ally%20%7C%20Legion%20Go%20%7C%20Claw-FF0055?style=flat&logo=gamepad)](https://github.com/kllakm/XboxGridSync)
[![Controller Navigation](https://img.shields.io/badge/Gamepad-Full%2010ft%20%2F%20FSE%20Nav-107C41?style=flat&logo=xbox)](https://github.com/kllakm/XboxGridSync)
[![Design](https://img.shields.io/badge/Design-WinUI%203%20%2F%20Fluent-00D05E?style=flat&logo=xbox)](https://xbox.com)
[![Releases](https://img.shields.io/github/v/release/kllakm/XboxGridSync?style=flat&color=2ca72c)](https://github.com/kllakm/XboxGridSync/releases)
[![Support](https://img.shields.io/badge/Support-Buy%20Me%20A%20Coffee-FFDD00?style=flat&logo=buy-me-a-coffee&logoColor=black)](https://buymeacoffee.com/enufstyle)

![Desktop Library](./docs/xboxgridsync1.jpg "Desktop Library View")

| | |
| :---: | :---: |
| ![Fullscreen Experience (FSE) & Controller Mode](./docs/xboxgridsync-fse.jpg "Fullscreen Experience (FSE) & Controller Mode") | ![Artwork Studio](./docs/xboxgridsync2.jpg "Artwork Studio") |
| **Fullscreen & Controller Mode** | **Artwork Studio** |
| ![List View](./docs/xboxgridsync-list.jpg "List View") | ![Settings](./docs/xboxgridsync3.png "Settings") |
| **List View** | **Settings** |

## Overview

Third-party games and custom shortcuts added to the **Xbox PC App** often appear with blurry, stretched, or missing icons—and Microsoft Store updates to the Xbox App regularly wipe custom artwork. **Xbox Grid Sync** solves both problems on desktop PCs and Windows handhelds (ROG Ally, Legion Go, MSI Claw, and similar devices). It mirrors your Xbox App library, fetches crisp 1:1 square covers into a local Artwork Vault, and keeps them protected automatically in the background.

## Key Features

- **Handheld & Controller Ready** — Auto-detects Windows gaming handhelds with Exclusive Fullscreen Experience (FSE) and full gamepad navigation.
- **Xbox App Library Mirroring** — Discovers only titles recognized by the Xbox PC App across Steam, Epic, GOG, EA, Ubisoft, Battle.net, and custom shortcuts, with no duplicates or ghost games.
- **Automatic 1:1 Artwork & Auto-Sync** — Automatically selects high-resolution square covers from SteamGridDB, official store sources, and Steam (plus clean app-icon tiles for shortcuts), and detects newly installed games in the background.
- **Artwork Studio** — Browse alternate covers, search live, drag-and-drop custom images, or restore any title back to its original cover.
- **Update Shield** — Automatically restores artwork after Xbox App updates via the System Tray or headless Windows Task Scheduler, safely deferring writes while the Xbox App is open.
- **Safe Backup & Recovery** — Stores master covers in a local Artwork Vault with one-click restore, Undo All Xbox Changes, and sanitized diagnostic exports.
- **Native Xbox Fluent UI** — Matches the Xbox PC App look and feel with automatic update notifications and a guided onboarding walkthrough.

## Download & Installation

Download the latest release from the [GitHub Releases](https://github.com/kllakm/XboxGridSync/releases) page:

| Target | File | Description |
| :--- | :--- | :--- |
| **Windows Installer** | `XboxGridSync-Setup.exe` | Standard setup installing to `%LOCALAPPDATA%\Programs\XboxGridSync` (no admin required). |
| **Portable** | `XboxGridSync-portable.exe` | Standalone executable with no installation required. |

Both builds share `%APPDATA%\XboxGridSync\` for your Artwork Vault and settings, so switching between them preserves everything.

**Quick start:** Launch Xbox Grid Sync, let it scan your Xbox App library, and click **Sync All Artwork**.

## Building from Source

Requires [Node.js](https://nodejs.org/) v20+ on Windows 10 or 11 (64-bit).

```powershell
git clone https://github.com/kllakm/XboxGridSync.git
cd XboxGridSync
npm install
npm start       # Run in development mode
npm run build   # Build both portable and installer binaries into dist/
```

## Support & Donate

If Xbox Grid Sync helped clean up your Xbox PC App library, consider buying a coffee to support continued development:

[![Buy Me A Coffee](https://img.shields.io/badge/Buy%20Me%20A%20Coffee-Donate-FFDD00?style=for-the-badge&logo=buy-me-a-coffee&logoColor=black)](https://buymeacoffee.com/enufstyle)

Direct link: [buymeacoffee.com/enufstyle](https://buymeacoffee.com/enufstyle)

<a href="https://buymeacoffee.com/enufstyle">
  <img src="docs/donate-qr.png" alt="Buy Me A Coffee QR Code" width="140" height="140" />
</a>

## Releases & Changelog

For full release notes and version history, see [GitHub Releases](https://github.com/kllakm/XboxGridSync/releases).
