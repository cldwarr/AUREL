# AUREL — Architecture

## 1. Technology decision

| Layer | Choice | Why |
|---|---|---|
| App shell | **Tauri 2** (WebView2) | ~10 MB binary, Rust backend, native window, Mica/Acrylic via `windowEffects`. No Electron. |
| Backend | **Rust** workspace of independent crates | Testable without the UI; safe; fast. |
| Win32/COM | `windows` crate 0.61 | Official bindings: Shell, COM, OLE clipboard, IFileOperation, IContextMenu. |
| UI | React 19 + TypeScript + Vite | Component model, virtualization (`@tanstack/react-virtual`). |
| Styling | Plain CSS with design tokens (CSS custom properties) | No runtime CSS-in-JS cost; themeable. |
| State | Zustand | Tiny, no boilerplate, per-pane stores. |

### Where Tauri is not enough — and the fix

| Limitation | Solution |
|---|---|
| WebView can't host native shell context menus | Rust builds an `HMENU` via `IContextMenu::QueryContextMenu`, shows it with `TrackPopupMenuEx` on the main HWND; window subclass forwards `WM_INITMENUPOPUP / WM_DRAWITEM / WM_MEASUREITEM / WM_MENUCHAR` to `IContextMenu2/3` so "Send to", "Open with", 7-Zip, Git etc. work. |
| HTML5 drag cannot produce `CF_HDROP` for other apps | Drag-out is started natively: `IShellFolder::GetUIObjectOf(IDataObject)` + `DoDragDrop`. Drag-in uses Tauri's native drop events (real paths). |
| File icons / thumbnails | `IShellItemImageFactory::GetImage` → PNG → served from custom protocol `thumb://` with LRU memory + disk cache. Lazy, only for visible rows. |
| Huge directories over IPC | Enumeration streams batches through a Tauri `Channel`; UI is virtualized. JSON payload is compact (short keys, epoch-ms timestamps). |
| Recycle Bin | Real Windows Recycle Bin through `IFileOperation` (`FOFX_RECYCLEONDELETE`); enumeration through the shell namespace (`FOLDERID_RecycleBinFolder`); restore via the shell `undelete` verb. Never a fake bin. |
| Clipboard | `CF_HDROP` + `Preferred DropEffect` (copy vs cut), interoperable with Explorer and every other file manager. |
| Mica / Acrylic | `windowEffects: ["mica"]` on Win11, acrylic on Win10, solid fallback when transparency is off (`HKCU\...\Personalize\EnableTransparency`). |

## 2. Workspace layout

```
AUREL/
├─ Cargo.toml                 workspace
├─ crates/
│  ├─ aurel-fs/               filesystem engine (pure Rust, cross-testable)
│  │    entry model, streaming enumeration, sorting, metadata,
│  │    create/rename, long paths (\\?\), name validation,
│  │    protected-path policy, folder size, hashing
│  ├─ aurel-transfer/         copy/move engine: queue, progress, pause/resume,
│  │    cancel, conflict resolution, atomic temp-file writes
│  ├─ aurel-win/              Windows integration (COM): known folders, drives,
│  │    recycle bin, clipboard, shell context menu, open/open-with,
│  │    properties dialog, icons/thumbnails, drag-out, theme
│  └─ aurel-search/           (Phase 4) index + Windows Search bridge
├─ src-tauri/                 thin Tauri host: commands, events, protocols
└─ src/                       React UI
   ├─ design/                 tokens, themes, primitives
   ├─ components/             Sidebar, Toolbar, Tabs, FileList, …
   ├─ views/                  Icon, List, Details, Column, Gallery
   ├─ state/                  zustand stores (tabs, panes, settings)
   └─ ipc/                    typed wrappers around invoke()
```

Rule: **`src-tauri` contains no logic** — it adapts crate APIs to commands. Every engine is unit-tested in its crate.

## 3. IPC contract

* Commands are `snake_case`, return `Result<T, AppError>`; `AppError` serializes as `{ kind, message, path? }` with kinds `NotFound | PermissionDenied | AlreadyExists | InvalidName | Protected | Busy | Cancelled | Io | Shell`.
* Directory listing: `list_dir(path, opts, channel)` → emits `{ batch: Entry[] }` … `{ done: { total, elapsed_ms } }`.
* Long jobs (transfers, folder size, search) return a `JobId`; progress via events `job://progress`, cancellation via `cancel_job(id)`.
* Filesystem watching: `watch(path)` → debounced `fs://changed { path }` events.

## 4. Windows APIs used

| Feature | API |
|---|---|
| Known folders | `SHGetKnownFolderPath` |
| Drives | `GetLogicalDrives`, `GetDriveTypeW`, `GetVolumeInformationW`, `GetDiskFreeSpaceExW` |
| Enumeration | `std::fs::read_dir` (FindFirstFileExW, `FIND_FIRST_EX_LARGE_FETCH`) |
| Attributes | `GetFileAttributesW`, `std::os::windows::fs::MetadataExt` |
| Recycle | `IFileOperation`, `SHEmptyRecycleBinW`, `SHQueryRecycleBinW` |
| Clipboard | `OpenClipboard`, `CF_HDROP`, `DROPFILES`, `RegisterClipboardFormatW("Preferred DropEffect")` |
| Context menu | `SHParseDisplayName`, `SHBindToParent`, `IShellFolder::GetUIObjectOf`, `IContextMenu/2/3`, `TrackPopupMenuEx`, `SetWindowSubclass` |
| Open / Open with / Properties | `ShellExecuteExW` (`open`, `properties` verbs), `SHOpenWithDialog` |
| Icons & thumbnails | `SHCreateItemFromParsingName`, `IShellItemImageFactory` |
| Watching | `ReadDirectoryChangesW` (via `notify`) |
| Elevation | `ShellExecuteExW` with `runas` for a helper process (never elevate the UI) |
| Search | Windows Search OLE DB (`Search.CollatorDSO`), own index fallback |
| Preview | `IPreviewHandler` hosted in a child HWND (Phase 5) |

## 5. Safety rules (enforced in `aurel-fs::policy`)

* No silent overwrite: every write path goes through conflict resolution.
* Copy writes to `name.aurel-partial` then renames → interrupted copies never leave a truncated target.
* Protected roots (`C:\Windows`, `C:\Program Files*`, drive roots, user profile root) require explicit confirmation for destructive ops.
* Name validation: reserved names (`CON`, `NUL`, `COM1`…), forbidden chars, trailing dot/space, `..` traversal.
* Long paths: all engine paths normalized to `\\?\` form internally, displayed without it.
* Reparse points (symlinks/junctions) are never followed during recursive delete/size.

## 6. Performance budget

| Metric | Target |
|---|---|
| Cold start to first paint | < 400 ms |
| Open folder, 100 000 entries | first rows < 50 ms, complete < 1.5 s, UI 60 fps |
| Idle CPU | ~0 % (no polling) |
| Idle RAM (Rust + WebView2) | < 120 MB |
