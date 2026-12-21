# AUREL — Development log

Status as of 2026-12-21: **Phases 1–3 done, parts of 4–6.** Latest: Russian UI, batch rename, search filters and
history, native drag-out, transparent sidebar. The app builds, starts, and does real file
management on the real file system. Architecture and Windows-API decisions: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Run / build / test

```powershell
npm install                 # once
npm run app                 # dev window with hot reload (Vite on :1420 + cargo run)
npx tauri build             # release exe + NSIS / MSI installers in target/release/bundle
cargo test --workspace      # Rust unit + integration tests
npx tsc -p tsconfig.json    # frontend type check
```

`AUREL_LOG=debug` enables backend logging. To inspect the UI of a running dev build, start it with
`WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9333` and attach any Chromium DevTools.

## Done — implemented and verified

"Verified" means: Rust tests pass, or it was exercised in the running app against real files
(scratch folder, never user data) and checked on screen / on disk.

### Core (Rust, `crates/`)
| Feature | How | Verified |
|---|---|---|
| Directory listing | `FindFirstFileExW` (basic info, large fetch), streamed in batches over a Tauri `Channel`, cancellable | tests (10k files, >300-char paths, missing dir); release build: 100k files — first rows ~15 ms, complete ~130 ms; re-sort 11–28 ms; ~60 DOM rows at any time |
| Long paths | internal `\\?\` form, stripped for display | test |
| Name validation | reserved device names, forbidden chars, trailing dot/space, 255 UTF-16 units, no traversal | tests |
| Create folder / file, rename | rename never overwrites (case-only rename allowed) | tests; app: rename onto an existing name is refused with a message |
| Real Recycle Bin | `IFileOperation` + `FOFX_RECYCLEONDELETE`; list, restore (`undelete` verb), purge, empty via the shell namespace | test round-trip; app: delete → Undo restores the file |
| Permanent delete | deletes links themselves (never follows junctions), clears read-only, policy-checked | tests |
| Protection | drive roots and Windows / Program Files / profile roots are hard-blocked; protected trees need confirmation | tests |
| Transfer engine | copy / move, `CopyFileExW` progress, atomic `*.aurel-partial` + rename, same-volume move = rename, folder merge, pause / resume / cancel, throughput + ETA | 7 tests; app: conflict dialog → Keep Both made `file 1 (2).txt` |
| Conflicts | Replace / Skip / Keep Both / Replace if Newer, apply-to-all; default (Enter) is Keep Both | app |
| Clipboard | `CF_HDROP` + Preferred DropEffect — interoperable with Explorer | ignored-by-default test (it replaces the user's clipboard) |
| Native shell context menu | `IContextMenu` 2/3 with message forwarding; third-party handlers work | built and compiles; not yet exercised by hand (it opens a real popup on screen) |
| Icons & thumbnails | `IShellItemImageFactory` → PNG over `thumb://`, LRU memory cache (96 MB), per-extension icon sharing | app: PNG thumbnails, file-type icons |
| Folder size, SHA-256, text preview | cancellable jobs | tests |
| File watching | `notify`, debounced 150 ms, per pane | app: a file created / deleted from outside appears / disappears |
| **Everything integration** (`aurel-win/src/everything.rs`) | Everything's own IPC (`WM_COPYDATA` + `EVERYTHING_IPC_QUERY2`) implemented in Rust — no SDK DLL. Only read-only IPC commands can be sent (whitelist). Status, scoped search, sizes of all sub-folders of a folder in one query, single folder size | unit tests (protocol parsing, scoping) + live test against Everything 1.4.1.1032; app: sizes match `du` (`.cargo` 638.0 MB, `Pictures` 437.6 MB); searches take 6–53 ms |
| **Batch rename** (`ops::batch_rename`) | all-or-nothing: validates every new name, refuses duplicates and names that exist and are not themselves being renamed away, then renames through temporary names (so swaps and cycles work) and rolls back on any failure; returns the pairs that undo it | 2 tests (swap + undo; a collision leaves the disk untouched); app: 5 files renamed with a pattern, Undo restored them |
| **Native drag-out** (`aurel-win/src/dragdrop.rs`) | shell `IDataObject` from PIDLs (`SHCreateShellItemArrayFromIDLists` → `BHID_DataObject`), drag image via `IDragSourceHelper`, `SHDoDragDrop` on the UI thread; returns copy / move / link | app: a real mouse drag of a file into Notepad opened it there; a drag onto a folder inside AUREL moved it on disk |
| Drives | label, FS, free / total, 1.5 s timeout per volume (no hang on dead network drives) | app (This PC) |

### UI (React, `src/`)
- Custom title bar, Windows caption buttons, Mica / Acrylic when Windows transparency is on, solid fallback.
- Light / dark / system theme, accent colour (system accent or presets); verified both themes on screen.
- Sidebar: favourites (known folders), drives with usage, Network, Recycle Bin with count; pin / unpin, reorder, custom sections, collapse.
- Toolbar: back / forward (with history menus), up, refresh, editable address bar (`%VAR%`, relative paths), breadcrumbs that are drop targets and keep the current folder visible when cut.
- Tabs: new, close, middle-click close, duplicate, reopen closed (Ctrl+Shift+T), reorder, move between panes, per-tab history, session restore.
- Multi-window (Ctrl+N, "Open in New Window") (implemented, not yet tested by hand).
- Views: Icons, List, Details (resizable / toggleable columns, sortable), Columns (Finder-style, preview column), Gallery. All virtualized.
- Dual pane (Ctrl+Shift+D) with adaptive toolbars for narrow panes.
- Preview pane + Info panel; Quick Look on Space (images, video, audio, PDF, text).
- Selection: click, Ctrl, Shift-range, rubber band, keyboard navigation, type-to-select, select all / invert.
- Drag and drop between panes, tabs, sidebar, breadcrumbs; files dropped in from Explorer (implemented, not yet tested by hand).
- Full keyboard map — see `src/keyboard.ts`.
- This PC, Network (UNC entry), Recycle Bin views; Settings dialog.
- **Search with Everything:** the search field searches the current folder *and all sub-folders*, or all drives
  (scope switch under the toolbar; from This PC it is always all drives). Debounced 120 ms, first 5 000 results,
  sorted by Everything in the tab's sort order; results show a Location column, open / rename / delete like
  normal items, and re-run after file operations. Everything syntax works (`ext:pdf size:>100mb dm:thisweek *.log`).
  Without Everything (not running, still indexing, or turned off in Settings) the field filters the current folder.
- **Folder sizes from Everything:** Size column, sorting by size, Info panel and selection totals use Everything's
  indexed folder sizes (requires "Index folder size" in Everything, on here). Refreshed after every reload of the
  folder. "Count items" still walks the folder for file / folder counts.
- **Search filters:** kind (folders, documents, images, video, audio, archives, code, programs), size and date chips
  under the search field (filter button in the field). With Everything they become Everything syntax
  (`file: ext:… size:a..b dm:>=…`), so they search all sub-folders; without Everything the same rules filter the
  current folder. Filters work without a query. Verified: images of 16 KB – 1 MB in Pictures → 63 results in 6 ms;
  fallback with Everything turned off.
- **Search history:** last 20 queries (saved on Enter or when leaving the field), dropdown when the field is focused
  and empty, arrow keys / Enter, remove one, clear all. Verified on screen.
- **Batch rename** (select several items → F2 / Rename): find & replace (match case, regular expressions with `$1`),
  add text before / after, numbered pattern (`{name} {n} {date} {parent}`, start / step / digits), change case;
  extensions untouched unless asked. Live preview; duplicate names, invalid names and bad regular expressions block
  the button. Undo in the toast.
- **Drag-out:** dragging files out of AUREL is a real shell drag — drop them on Explorer, the desktop, mail, editors,
  messengers. Drops into AUREL (from AUREL or from Explorer) land on the folder under the cursor (rows, sidebar,
  breadcrumbs, tabs, columns) with Explorer's rules: same drive = move, other drive = copy, Ctrl = copy,
  Shift = move. Dropping on the Recycle Bin recycles. A hint next to the cursor says what will happen.
- **Russian localization** (`src/i18n`): all UI strings, file kinds, backend error messages; Russian plural forms;
  decimal comma in sizes. Settings → Language (Like Windows / English / Русский); the window reloads.
  Missing translations are collected in `window.__i18nMissing` in dev builds (empty after going through the views).
- **Transparent sidebar:** Settings → Sidebar background: Transparent (Acrylic: windows behind AUREL show through,
  blurred), Mica (tinted with the wallpaper) or Solid. Verified with a screen capture: the wallpaper shows through
  the sidebar. Needs "Transparency effects" on in Windows.
- Each pane is wrapped in an error boundary, so a crash shows a message in that pane instead of a blank window.

## Outstanding (in priority order)

1. **Search without Everything** — still needed: Windows Search (`ISearchFolderItemFactory` / OLE DB)
   integration, own USN-journal index for machines without Everything. Hidden / system files cannot be hidden in Everything results unless Everything indexes attributes
   (off here); Everything 1.5's named-pipe IPC (SDK3) is not supported yet — 1.5 works only in 1.4-compatible mode.
2. **Archives** — ZIP create / extract / browse (`zip` crate), TAR, 7z via `sevenz-rust`.
3. **Disk thumbnail cache** — thumbnails are cached in memory only.
4. Shortcuts (`.lnk`) resolution when navigating; properties for multiple files; ACL / permissions view; ADS listing.
5. UAC: operations that fail with access denied should offer "retry as administrator" through an elevated helper (currently the error is shown and "Run as administrator" exists only for launching programs).
6. MTP devices (phones/cameras) via the shell namespace.
7. Productivity: tags, recent files / locations, duplicate finder.
8. Release: signed installer, auto-updater, optional "open folders in AUREL" registration (opt-in and reversible; never replacing `explorer.exe` as the shell).
9. More languages (a new dictionary file in `src/i18n`; English and Russian exist).

## Known issues

- Real folder names ("Users" in the breadcrumbs) are shown as they are on disk; Explorer's `desktop.ini` display names are not read.
- Alt while dropping (create a shortcut) is not supported; the default move / copy rule applies.
- **Two AUREL instances with different WebView2 arguments** (e.g. a dev build with remote debugging while the release build runs) cannot share the WebView2 profile (error 0x8007139F at start). For dev, set `WEBVIEW2_USER_DATA_FOLDER` to a separate folder.
- **Dev-mode slowness on 100k-item folders:** re-sorting takes ~0.5 s in the *dev* build, almost all of it React's
  dev-only prop-diff tracing (`addObjectDiffToProperties`). The release build re-sorts the same folder in 11–28 ms.
- Inactive-pane / ancestor-column selection colour is low-contrast with some purple accents in dark mode.
- Native context menus use the light Win32 style in dark mode (needs the undocumented `SetPreferredAppMode`).
- `npm install` warns that esbuild's postinstall was blocked by `allowScripts`; the build works regardless.

## Fixed during verification (2026-12-21)
- Infinite render loop on start: zustand selectors returning new arrays (`Object.values`, `filter`) → `useShallow`.
- Column view scrolled away from the current folder: `scrollIntoView` in ancestor columns also scrolled the strip horizontally.
- A rename left open while navigating away disabled every keyboard shortcut.
- "info" toasts inherited the Info panel's `.info` styles.
- Toolbars overflowed into the neighbouring pane in dual-pane mode.
- **Big folders were cut short:** Tauri channel messages can arrive after the command returns, so the last batches (13k of 100k entries in the release build) were dropped. `api.listDir` now waits until it has received as many entries as the backend reports.
- Re-sorting 100k items took ~600 ms: names are now ranked once per listing, so later sorts compare numbers only.
- My first Everything status call sent IPC command 4 (EXIT) because wParam / lParam were swapped, which closed the user's Everything; it was restarted with `-startup`. `ipc()` now sends `wParam = command` and refuses anything outside a read-only whitelist.
- The search-history dropdown was clipped by the toolbar in narrow panes; it is now positioned against the window.
- The status bar counted items left out by a search filter as "hidden".
- Vite can miss a second quick edit of a file on Windows and keep serving the old module (seen as a `ReferenceError`); touching the file fixes it.
