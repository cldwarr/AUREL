# AUREL — Development log

Status as of 2026-12-22: **Phases 1–3 done, parts of 4–6.** Latest (0.5.0): folders pinned to a sidebar
whose sections can be moved, the folder's name works as a tab, Markdown shown as a page, own keys for quick open, Mica instead of Liquid Glass. The app builds, starts, and does real file
management on the real file system. Architecture and Windows-API decisions: [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Run / build / test

```powershell
npm install                 # once
npm run app                 # dev window with hot reload (Vite on :1420 + cargo run)
npx tauri build             # release exe + NSIS / MSI installers in target/release/bundle
cargo test --workspace -- --include-ignored   # all Rust tests (the ignored ones need a desktop session / touch the clipboard)
npx tsc -p tsconfig.json    # frontend type check
```

### Releases and updates

Installed copies update from GitHub Releases (`tauri-plugin-updater`): they read
`https://github.com/cldwarr/AUREL/releases/latest/download/latest.json` at start (after 15 s) and every 6 hours,
offer the update in a toast and in Settings → Updates, and install it only when the user clicks (the app restarts).
Installers are signed; the app accepts only updates signed with the key whose public half is in
`tauri.conf.json` (`plugins.updater.pubkey`).

- **Signing key:** `%USERPROFILE%\.tauri\aurel-updater.key` (no password), never in the repository. Losing it means
  installed copies can't be updated any more (they would need a manual reinstall with a new key).
- **One-time GitHub setup:** repository → Settings → Secrets and variables → Actions → New repository secret
  `TAURI_SIGNING_PRIVATE_KEY` = the contents of that file.
- **CI notes:** tests that need an interactive desktop are `#[ignore]`d on the runner; tauri-action's TOML parser
  rejects a BOM at the start of `Cargo.toml`.
- **Publishing a version:** `npm run release -- 0.2.1` (clean working tree) sets the version in `tauri.conf.json`,
  `package.json` and `Cargo.toml`, commits, tags `v0.2.1` and pushes. `.github/workflows/release.yml` then runs the
  tests, builds and signs the installer and publishes the release with `latest.json`.
- **Local signed build + install for this machine:** `$env:TAURI_SIGNING_PRIVATE_KEY = Get-Content -Raw
  $HOME\.tauri\aurel-updater.key; npx tauri build`, then `.\scripts\install-local.ps1` (per-user install into
  `%LOCALAPPDATA%\AUREL`, no administrator rights, starts AUREL).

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
| **Archives** (`crates/aurel-archive`) | ZIP browsed like a folder (central directory parsed once and cached by path + size + mtime; names in UTF-8 or the OEM code page, e.g. CP866). Extract ZIP / 7z / TAR / .tar.gz / .tar.bz2 / .tar.xz: "Extract All" (new folder next to the archive, removed again on failure or cancel) or "Extract Here". Copy items out of a browsed ZIP. Create ZIP (Deflate, ZIP64 for big files) via `*.aurel-partial` + rename. Safety: entry paths cleaned (no `..`, absolute paths, drive letters, device names, forbidden characters), links never recreated, nothing overwritten (`create_new`, free names `name (2)`), free-space check, extraction stops when an archive unpacks to far more than it declares. Jobs run in the background and show in Transfers (cancel) | 8 tests (zip-slip, no overwrite, round trip with Cyrillic names, copy out, cancel leaves nothing, tar.gz with a symlink, 7z, name cleaning); app: opened a ZIP as a folder, extracted ZIP and tar.gz twice (`пример`, `пример (2)`), copied a folder out, opened a file from inside, compressed a folder → `src.zip` (rename started) |
| **Disk thumbnail cache** (`src-tauri/src/diskcache.rs`) | app cache folder (`%LOCALAPPDATA%\app.aurel.files\thumbs`; not the install folder `%LOCALAPPDATA%\AUREL`), key = SHA-256 of path + size + mtime, 512 MB cap with LRU trimming to 80 %, atomic writes; icons stay memory-only. Settings shows the size and can clear it | app: 3 thumbnails written (5.7 KB), size shown in Settings |
| **Shortcuts** (`shell::read_link`) | `IShellLinkW` read without `Resolve` (no searching, no UI). A shortcut to a folder opens inside AUREL; others run through the shell with their arguments; missing targets are reported; "Open File Location" | app: a .lnk to a folder navigated there |
| **Properties of several items** | `SHMultiFileProperties` with the shell data object (shared with drag-out) | built; opens a native window, not clicked through |
| **Retry as administrator** (`shell::elevated`) | after "Access denied" (delete, recycle, rename, new folder, and per item in the copy / move error dialog) the operation is redone by Windows' copy engine (`IFileOperation` + `FOFX_REQUIREELEVATION`): Windows shows UAC, AUREL itself never runs elevated, conflicts go to Windows' own dialog (no silent overwrite), protected-folder policy still applies | app: New folder in `C:\Program Files` → error toast with "Retry as Administrator"; the UAC path itself was not run (it needs the user's consent) |
| **Own search index** (`crates/aurel-index`) | names of every file under the indexed folders (default: the home folder minus `AppData\Local\Temp`) in a compact tree (string arenas, u32 ids); parallel scan; kept current by `notify` (500 ms debounce, one folder re-read per change); saved to `app cache\index\names.bin` (`AURIDX02`, corruption-checked, atomic). Query: words, quotes, `*`/`?` globs, `ext:a;b`, `folder:`, `file:`, size / date / kind filters, sorted before paths are built | 6 tests; app: 288k entries, full scan 0.5–0.6 s, loaded from cache at start; "aurel" in 66 ms, `*.lnk` 149 ms, kind=image 18,829 hits in 109 ms |
| **Content search** (`aurel-index/src/content.rs`) | text inside files: UTF-8 / UTF-16 / Latin-1, docx / xlsx / pptx / odt / ods / odp (zip + XML text), binary types and files > 64 MB skipped, multithreaded, cancellable, 20 s limit; Windows Search answers first when the folder is in its index | tests (UTF-16, docx); app: "configureIndex" in `src` → 2 files in 8 ms; "the" in Documents via the index → 19 files |
| **Windows Search** (`aurel-win/src/wsearch.rs`) | `ISearchManager` crawl-scope check + OLE DB SQL (`Search.CollatorDSO`, ADO late-bound) for names and `CONTAINS` text; `System.ItemUrl` → real path | ignored test: Start Menu answered in ~19 ms with existing paths (this machine indexes only the Start Menu) |
| **Native preview handlers** (`aurel-win/src/preview.rs`) | the same `IPreviewHandler` COM objects Explorer uses (RTF, fonts, PDF, Office when installed …), hosted in a child window placed over the preview area and hidden while menus / dialogs cover it; colours follow the theme | app: RTF and TTF handlers loaded and placed (the handler runs in `prevhost.exe`); hidden under a menu |
| **Duplicate finder** (`aurel-fs/src/dupes.rs`) | size → SHA-256 of the first 64 KB → full SHA-256; links and online-only cloud files skipped; dialog keeps the oldest / newest / shortest-path copy and recycles the rest (one copy per group always stays) | test (same size + same head but different tail is not a duplicate; same root twice); app: found the pair, recycled one copy, original kept |
| **Recent items** (`aurel-win/src/recent.rs`) | Windows Recent folder (shortcuts resolved without UI) merged with AUREL's own list of opened files and visited folders; files opened from AUREL are added with `SHAddToRecentDocs` | app: order by time opened; Windows' list is empty here because `Start_TrackDocs=0` |
| **NTFS details** (`aurel-win/src/ntfs.rs`) | owner + ACL (`GetNamedSecurityInfoW`, account names, Explorer's permission levels and inheritance scope); alternate data streams (`FindFirstStreamW`), "downloaded from the internet" mark with its source URL and **Unblock**; hard links (count, every name via `FindFirstFileNameW`, **Create Hard Link**, never replacing) | tests (streams, unblock, links, ACL levels); app: Zone.Identifier shown and removed, hard link created and listed |
| **Network & devices** (`aurel-win/src/namespace.rs`) | `\\server` lists its shares (`NetShareEnum`); computers from the Network folder (12 s limit); shell-namespace folders as `::shell:<parsing name>` — phones / cameras (MTP) under This PC and in the sidebar: browse, open (temporary copy), copy / move in and out, delete, new folder through `IFileOperation` | tests (shell listing, IFileOperation copy, new folder, local shares); app: `\\localhost` shares, Libraries → Documents → a real folder with correct breadcrumbs. Not tested with a phone (none connected); network discovery is off here |
| **Explorer integration** (`aurel-win/src/integration.rs`) | opt-in "Open folders in AUREL": an "Open in AUREL" verb on folders and drives made the default verb, plus Win+E, all under `HKCU\Software\Classes`; turning it off deletes exactly those keys; the uninstaller runs `aurel.exe --unregister-shell` (not during updates). One instance: a second `aurel.exe <path>` opens the path as a tab in the running window. Native menus follow the app theme (`SetPreferredAppMode`) | test (set → read back → unset leaves no keys) |

### UI (React, `src/`)
- **Search bar:** scope (this folder / everywhere), Names / Contents, and a badge naming the engine that answered (Everything, AUREL index, Windows Search, folder scan). Settings → Search: index on/off, indexed and excluded folders, status, Rebuild.
- **Tags:** seven colour tags (renamable), dots after names, a Tags section in the sidebar, a view per tag; tags follow renames.
- **Favorites** can hold files as well as folders (a click opens the file).
- Custom title bar, Windows caption buttons, Mica / Acrylic when Windows transparency is on, solid fallback.
- Light / dark / system theme, accent colour (system accent or presets); verified both themes on screen.
- Sidebar: Recent and This PC on top, favourites (known folders) with outline icons in the accent colour (Settings → Sidebar icons: one
  colour or coloured), drives with usage or an eject button, Network, Recycle Bin with count; pin / unpin, reorder, custom sections, collapse.
- Toolbar (also the title bar): back / forward (with history menus), the folder's name (a press edits the path: `%VAR%`, relative paths), four views,
  sort and arrange, share, tags, "•••" (everything else), new tab, preview, dual pane, a search button that opens into a field.
- Tabs: new, close, middle-click close, duplicate, reopen closed (Ctrl+Shift+T), reorder, move between panes, per-tab history, session restore.
- Multi-window (Ctrl+N, "Open in New Window") (implemented, not yet tested by hand).
- Views: Icons, List (id `details`: resizable / toggleable / movable columns, sortable), Columns (Finder-style, preview column), Gallery, Compact List (id `list`). All virtualized.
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
- **Liquid Glass is gone (0.5.0)**, with its engine, `@ui-sdk/*` and Tailwind. Mica is the default; saved settings with the old look are moved to
  it once (`settings.revision` 2). Segmented controls, switches and sliders are plain CSS (`components/controls.tsx`).
- **Selection as in Finder:** neighbouring selected rows are one block, round only outside, with hairlines between (`joins-up` / `joins-down` in
  `views.css`; `joinsOf` in `ColumnView.tsx`). List, Compact List, Columns and the Recycle Bin; `--selection` is the accent, darker.
- **Sidebar** (`src/sidebarDrag.ts`, pointer events: HTML drag and drop never fires in a WebView that takes file drops): pin from the context menu,
  the "+" of a section or by dropping between pinned folders; drag rows between sections; drag section titles or use Move Up / Move Down
  (`settings.sidebarOrder`); dropping on a tag tags. Verified with simulated input: pinning (menu and drop), unpinning, tagging, moving rows and sections, own sections.
- **The title is the tab** when a pane has one (`useSolo` in `tabDrag.ts`, `Title` in `Toolbar.tsx`): dragged out it opens a new window and this one
  stays; dropped on another AUREL window it moves there and the empty window closes. With a second tab it glides down into the strip
  (`titleToTab`) and back up. Verified with the real mouse: both cases.
- **Markdown** (`components/Markdown.tsx`, its own chunk): react-markdown + GFM in Quick Look, the preview pane and Gallery; Page / Source
  or Ctrl+U. HTML goes through `rehype-sanitize`; pictures from the web are not fetched; web links open through `open_url` (http, https, mailto
  only); a link to a file selects that file, never starts it. Verified: tables, task lists, local pictures, anchors, a `<script>` and `onerror` that do nothing.
- **Keys of quick open** (`lib/keys.ts`, `KeyField.tsx`): any combination AUREL does not use itself, by key position. Optionally system-wide
  (`tauri-plugin-global-shortcut`, `set_global_key`, off by default): brings the last used window forward. Verified: recorded, refused, from a minimised window.
- **Row of buttons in the context menu** (`MenuItem.buttons`): Cut, Copy, Rename, Delete; mouse and arrow keys.
- **Finder layout (0.4.0):** one toolbar row, the tab bar under it only from the second tab on (Settings → Always show the tab bar), the path
  at the bottom (`PathBar.tsx`; goes on to the selected item, takes drops), striped rows. The toolbar is a CSS container: groups leave in a
  fixed order when it is narrow. A window with one tab takes a dragged tab on its toolbar (`slotAt`).
- **Folders opened in place** (`src/state/tree.ts`): the triangle or → / ← in List and Compact List. Opened folders are watched; `FileItem.depth`
  gives the indent; actions drop items that lie inside a selected opened folder. Verified: keys, live changes, rename and delete inside one.
- **Share** (`aurel-win/src/share.rs`): the Windows share sheet for files. **Eject** (`shell::eject`): the shell's own verb. Verified on screen: the sheet
  opens with the file; a mounted ISO is ejected, and drives appear and leave by themselves (`drives-changed`, letters are looked at every
  2 s). Not verified: a real USB stick, sending through a share target.
- **Drop-down lists** (`components/Select.tsx`) open AUREL's own menu. Do not use a native `<select>`: its popup is drawn by the
  system and does not follow the theme.
- **Everything** (`aurel-win/src/everything.rs`): when it is installed and wanted but not running, AUREL starts it once per run
  (`-startup`, in the tray); later the search bar and Settings show "Start Everything". Until it answers a slower engine is used,
  then open searches run again. Measured: 3–16 ms a query on 1.15 million items, 53 ms sorted by kind.
  - Never start Everything, or a debug AUREL that starts it, from a sandboxed tool shell and leave it running: that copy could not
    read D: ("failed to read NTFS boot sector: 50" in its debug log), silently kept old results for the drive, and ended with the shell.
- **Tab dragging** (`src/tabDrag.ts`, pointer events): reorder, to the other pane, out into a new window, into another AUREL
  window. A native layered window carries the picture (`crates/aurel-win/src/ghost.rs`). The other window confirms before the tab
  leaves this one, so a tab is never lost. Checked with the real mouse on one monitor (tearing off, merging back) and with
  simulated input (order, Escape, other pane, no answer). Not checked: monitors with different scaling.
- **Several windows:** the main window keeps the session; when it is closed another one takes over. Settings follow in all windows.
- **Colour schemes:** ten (`themes.css`).
- **Quick open** (Ctrl+K or the keys chosen in Settings, or ⌘ above the sidebar): one field for open tabs, places, recent items, commands, typed paths and files
  from Everything or the AUREL index. Enter opens; Ctrl+Enter opens a new tab or shows the file in its folder.
- **Path row:** when the path is too long its first folders move into a "…" menu.
- **Transparent sidebar:** Settings → Window material: Mica (tinted with the wallpaper, the default), Transparent (Acrylic: windows
  behind AUREL show through, blurred) or Solid. Verified with a screen capture: the wallpaper shows through
  the sidebar. Needs "Transparency effects" on in Windows.
- **Themes:** Settings → Color scheme: Standard, Graphite, Midnight, Sand, Forest, Rose, Contrast (OLED black), each with
  light and dark variants (`src/styles/themes.css`, surfaces as RGB tokens so glass effects keep working). The cards
  preview the real colours.
- **Folder icons like Windows:** special folders (Desktop, Documents, Downloads, Pictures, Music, Videos, Screenshots,
  Contacts, Favorites, Links, Saved Games, Searches, 3D Objects, OneDrive) get a coloured emblem on the folder, in every
  view, the sidebar, tabs and the preview.
- **Folder colours:** Settings → Folder colour (accent, 10 presets, custom); single folders via right-click → Folder
  Colour. Verified on screen.
- **Zoom with Ctrl + wheel** (and Ctrl + / Ctrl −): smooth icon sizes 48–256 px, zooming out past the smallest icons
  switches to List, then Compact List (and back); a small pill shows the size. Verified in the app.
- **Animations** (all off with "reduce motion"): tabs grow in and shrink out, the folder content fades in on
  navigation, search bar and preview slide in, buttons press, the zoom pill. Verified: new / closed tab get
  `entering` / `closing`.
- **List view:** rows look as wide as the pane, but only the columns take the mouse; the empty area to the right is background, so a drag there starts a
  rubber-band selection instead of grabbing a row. Verified (hit test lands on the background).
- **Updates** (`src/updater.ts`): Settings → Updates shows the version, "Check Now", "Update and Restart" with download
  progress, and "Check for updates automatically". Installing while copies are running asks first. Verified: signed
  0.2.0 build installed per-user and started; release v0.2.2 published by the workflow with `latest.json`
  (`windows-x86_64-nsis` → `AUREL_0.2.2_x64-setup.exe`), signed with the key whose public half is in the app
  (key ids match).
- Each pane is wrapped in an error boundary, so a crash shows a message in that pane instead of a blank window.

## Performance

Measured on 2026-12-21 in the dev build (React dev mode), 240 scroll steps, main-thread time before → after:

| | before | after |
| --- | --- | --- |
| Details, 21k items (WinSxS) | 1178 ms | 738 ms |
| Icons, 4.9k items (System32) | 2337 ms, 10.6 ms per frame | 1136 ms, 5.5 ms per frame |
| Columns, 21k items | every row in the DOM | about 100 rows |
| Reading a 100k folder again: name order | full sort (119 ms) | 30 ms |

- Rows and cells are memoised on stable handlers and columns: scrolling renders only the rows that come into view.
- Columns view and Recycle Bin are virtualized. A chosen item scrolls into view even when it is listed later (going up).
- A changing folder refreshes at most about once a second while changes keep coming (it used to wait until they stopped), and
  slow folders less often (`folderChanged`). Refreshes that overlap are merged.
- Rubber band: no work on frames where nothing changed. No backdrop blur on the list header, no filter on every folder icon.
- Settings, batch rename, duplicates and quick open are separate chunks, fetched when idle.

## Outstanding (in priority order)

1. **Verify by hand:** "Open folders in AUREL" on a real desktop (the dev environment redirects HKCU writes), MTP with a
   real phone, Office preview handlers (not installed here), network computers with discovery on.
2. **Search:** Everything 1.5's named-pipe IPC (SDK3); hidden / system files cannot be hidden in Everything results
   unless Everything indexes attributes. The own index reads folders (no USN journal yet).
3. **Archives, next steps** — browsing 7z / TAR like folders (extract works), password-protected archives,
   RAR (read-only, licence permitting), adding files to an existing ZIP.
4. Devices: drag & drop and the native context menu for MTP items; thumbnails from devices.
5. Small items: pane sync, compare files in the conflict dialog.
6. Architecture: plugins, crash reports, settings migration, UI tests.
7. Release: code-signing certificate for the installer (SmartScreen). MSI has no uninstall hook for the Explorer
   integration (use the NSIS installer, or turn it off in Settings before uninstalling).
8. More languages (a new dictionary file in `src/i18n`; English and Russian exist).

## Known issues

- Real folder names ("Users" in the breadcrumbs) are shown as they are on disk; Explorer's `desktop.ini` display names are not read.
- **Per-folder colours are stored by path:** a coloured folder keeps its colour when renamed in AUREL, but loses it
  when it is moved, or renamed outside AUREL.
- Browsed ZIPs are read-only; a file opened from inside one is a read-only temporary copy in `%TEMP%\AUREL\open`
  (changes are not written back to the archive).
- Dragging items out of a browsed ZIP to other apps uses Windows' own ZIP handler (depends on it being enabled).
- Alt while dropping (create a shortcut) is not supported; the default move / copy rule applies.
- **Two AUREL instances with different WebView2 arguments** (e.g. a dev build with remote debugging while the release build runs) cannot share the WebView2 profile (error 0x8007139F at start). For dev, set `WEBVIEW2_USER_DATA_FOLDER` to a separate folder.
- **Dev-mode slowness on 100k-item folders:** re-sorting takes ~0.5 s in the *dev* build, almost all of it React's
  dev-only prop-diff tracing (`addObjectDiffToProperties`). The release build re-sorts the same folder in 11–28 ms.
- Inactive-pane / ancestor-column selection colour is low-contrast with some purple accents in dark mode.
- Tags and recent items are stored by path: renames inside AUREL keep them, moves and outside renames lose them
  (tags of missing items are dropped when a tag view is opened).
- Device (MTP) folders show no icons or thumbnails from the device and cannot be dragged.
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
- The search-history dropdown was clipped by the toolbar in narrow panes; it now hangs from the search field, over the files.
- An icon that Windows refused right after the start stayed a broken picture; it is asked for again (0.4.0, seen on a cold start).
- The name in a selected row was dark on blue in light themes (0.4.0).
- The status bar counted items left out by a search filter as "hidden".
- The colour-scheme row in Settings had the Columns view's border: both used the class `column` (renamed to `stack`).
- Vite can miss a second quick edit of a file on Windows and keep serving the old module (seen as a `ReferenceError`); touching the file fixes it.
