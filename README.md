<p align="center"><img src="assets/logo.svg" alt="" width="96"></p>
<h1 align="center">AUREL</h1>
<p align="center">A fast, beautiful file manager for Windows.<br>A real replacement for Explorer, built with Rust, Tauri and React.</p>
<p align="center">
  <a href="https://github.com/cldwarr/AUREL/releases/latest"><img src="https://img.shields.io/github/v/release/cldwarr/AUREL?style=flat-square&label=release&color=0a84ff" alt="Release"></a>
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-5b6b82?style=flat-square" alt="Windows 10 | 11">
  <img src="https://img.shields.io/badge/Rust-Tauri%202-5b6b82?style=flat-square" alt="Rust, Tauri 2">
</p>
<p align="center"><a href="https://github.com/cldwarr/AUREL/releases/latest"><b>Download for Windows</b></a></p>
<p align="center"><b>English</b> · <a href="README.ru.md">Русский</a></p>

<p align="center"><img src="docs/screenshots/en/main.webp" alt="AUREL" width="920"></p>

## Install

Download `AUREL_…_x64-setup.exe` from the [latest release](https://github.com/cldwarr/AUREL/releases/latest) and run it: no administrator rights needed. AUREL then updates itself (Settings → Updates). The installer is not signed with a paid certificate, so Windows SmartScreen may ask first: **More info → Run anyway**.

## At home at once

One calm row of tools, the folder's name in the title, a plain sidebar, a striped list: if you know Finder, you know AUREL. Folders open in place with <kbd>→</kbd>, the path at the bottom takes files you drop on it, and drives have an eject button. From Explorer come drive letters, the Windows context menu, the path you can type and <kbd>F2</kbd>.

<p align="center"><img src="docs/screenshots/en/dark.webp" alt="The list with a folder opened in place and the preview pane, dark theme" width="860"></p>

## Your sidebar

Pin any folder: from its menu, with the **+** beside a section, or by dropping it between the others. Add sections of your own and drag them, Favorites, Locations and Tags into the order you like.

## Markdown, as it should look

<kbd>Space</kbd> on a `.md` file shows a page: headings, tables, task lists, code, the pictures beside it. **Page / Source** or <kbd>Ctrl</kbd>+<kbd>U</kbd> switches to the text and back. The same works in the preview pane and in Gallery.

<p align="center"><img src="docs/screenshots/en/markdown.webp" alt="A Markdown file in Quick Look" width="860"></p>

## Your colours

Mica tints the window with your wallpaper; Transparent and Solid are there too. Ten colour schemes, light and dark, any accent, any folder colour.

<p align="center"><img src="docs/screenshots/en/settings.webp" alt="Settings: themes, colour schemes, accent" width="860"></p>

## Two panes, many windows

Drag tabs to reorder them, across to the other pane, or out of the window to get a new one, and back in again. With a single tab, the folder's name at the top is the tab: grab it.

<p align="center"><img src="docs/screenshots/en/dual.webp" alt="Two panes, many windows" width="860"></p>

## Quick open

<kbd>Ctrl</kbd>+<kbd>K</kbd> opens one field for everything: tabs, places, recent files, commands, a path you type, and files from the index. Choose your own keys in Settings, and let them work from any program.

<p align="center"><img src="docs/screenshots/en/palette.webp" alt="Quick open" width="860"></p>

## Rename many files at once

Replace, add, number or change case, with regular expressions and a live preview of every new name. Nothing is ever overwritten silently.

<p align="center"><img src="docs/screenshots/en/rename.webp" alt="Rename many files at once" width="860"></p>

## Everything it does

| | |
| --- | --- |
| **Views** | Icons, List, Columns, Gallery and Compact List, smooth with 100,000 items in a folder; folders open in place |
| **Tabs and windows** | Reorder, tear off, merge back, dual pane, sessions restored on start |
| **Files** | A queue for copying and moving with pause and conflict questions; the real Recycle Bin, clipboard, share sheet and Windows context menu |
| **Search** | AUREL's own instant index, or [Everything](https://www.voidtools.com/) if it is running; filters by kind, size and date; search inside files |
| **Look inside** | Quick Look on <kbd>Space</kbd>, preview pane, ZIP archives as folders |
| **Order** | Colour tags, folder colours, duplicate finder, folder sizes |
| **Windows** | Phones and cameras, network places, NTFS permissions and streams, optional default file manager |
| **Languages** | English and Russian |

## Keyboard

| Keys | Action |
| --- | --- |
| <kbd>Ctrl</kbd>+<kbd>K</kbd> | Quick open (you can choose other keys) |
| <kbd>Ctrl</kbd>+<kbd>T</kbd> / <kbd>Ctrl</kbd>+<kbd>W</kbd> | New tab / close tab |
| <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>T</kbd> | Reopen a closed tab |
| <kbd>Space</kbd> | Quick Look |
| <kbd>Ctrl</kbd>+<kbd>U</kbd> | Markdown: page / source |
| <kbd>→</kbd> / <kbd>←</kbd> | Open / close a folder in the list |
| <kbd>Ctrl</kbd>+<kbd>L</kbd> | Type a path |
| <kbd>F2</kbd> | Rename (several items: batch rename) |
| <kbd>Ctrl</kbd>+<kbd>1</kbd> … <kbd>5</kbd> | Switch view |
| <kbd>Ctrl</kbd>+<kbd>wheel</kbd> | Icon size |
| <kbd>Ctrl</kbd>+<kbd>,</kbd> | Settings |

## Build it yourself

Needs Windows 10 or 11, Rust (stable, MSVC), Node 20+ and WebView2.

```sh
npm install
npx tauri dev                 # development
npx tauri build --no-bundle   # → target/release/aurel.exe
cargo test --workspace        # Rust tests
```

[DEVELOPMENT.md](DEVELOPMENT.md) says what is done, what is verified and what is not. [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) explains the design.

## Credits

Built on [Tauri](https://tauri.app), [React](https://react.dev), [Lucide](https://lucide.dev) icons and [TanStack Virtual](https://tanstack.com/virtual). The pictures in the screenshots were drawn for this page.
