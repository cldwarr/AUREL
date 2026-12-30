import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  EverythingResults,
  EverythingSort,
  EverythingStatus,
  IndexStatus,
  IndexQuery,
  IndexResults,
  ContentResults,
  DupGroup,
  FileSecurity,
  NtfsInfo,
  NetShare,
  ShellItem,
  ConflictChoice,
  Details,
  Drive,
  ErrorChoice,
  KnownFolder,
  MenuOutcome,
  OpKind,
  RawEntry,
  RecycledItem,
  SizeInfo,
  SystemAppearance,
} from "./types";

/** Typed wrappers around the Rust commands. Every call rejects with an `FsError`. */
/** The point of a window (CSS px) that goes under the cursor, and the window's size. */
export interface WindowGrab {
  x: number;
  y: number;
  width?: number;
  height?: number;
}
/** The AUREL window under the cursor, and the cursor in its CSS pixels. */
export interface DragOver {
  label: string;
  x: number;
  y: number;
}

export const api = {
  /** Streams a folder in batches. Resolves only after every batch has been delivered:
   *  channel messages are not ordered with the command's response, so the last batches of a
   *  big folder can arrive after `invoke` has already resolved. */
  async listDir(path: string, onBatch: (batch: RawEntry[]) => void) {
    let received = 0;
    let wake: (() => void) | null = null;
    const channel = new Channel<RawEntry[]>();
    channel.onmessage = (batch) => {
      received += batch.length;
      onBatch(batch);
      wake?.();
    };
    const res = await invoke<{ path: string; total: number; elapsedMs: number }>("list_dir", { path, onBatch: channel });
    const deadline = Date.now() + 10_000; // never hang the UI if a message is lost
    while (received < res.total && Date.now() < deadline) {
      await new Promise<void>((r) => {
        wake = r;
        setTimeout(r, 250);
      });
      wake = null;
    }
    return res;
  },
  /** Native OLE drag of files (to other apps or back into AUREL). */
  startDrag: (paths: string[]) => invoke<"none" | "copy" | "move" | "link">("start_drag", { paths }),
  share: (paths: string[], title: string) => invoke<void>("share", { items: paths, title }),
  eject: (path: string) => invoke<void>("eject", { path }),
  keyState: () => invoke<{ ctrl: boolean; shift: boolean; alt: boolean }>("key_state"),
  setBackdrop: (kind: "acrylic" | "mica" | "none") => invoke<boolean>("set_backdrop", { kind }),
  thumbCacheSize: () => invoke<number>("thumb_cache_size"),
  thumbCacheClear: () => invoke<number>("thumb_cache_clear"),
  listSubdirs: (path: string, includeHidden: boolean) => invoke<RawEntry[]>("list_subdirs", { path, includeHidden }),
  stat: (path: string) => invoke<RawEntry>("stat", { path }),
  details: (path: string) => invoke<Details>("details", { path }),
  /** Opens a web or mail address in the browser; the backend takes nothing else. */
  openUrl: (url: string) => invoke<void>("open_url", { url }),
  /** The key combination that opens Quick open from any program; null turns it off. */
  setGlobalKey: (combo: string | null) => invoke<void>("set_global_key", { combo }),
  resolvePath: (input: string, cwd?: string) => invoke<{ path: string; isDir: boolean }>("resolve_path", { input, cwd }),
  createFolder: (parent: string, name?: string) => invoke<string>("create_folder", { parent, name }),
  createFile: (parent: string, name: string) => invoke<string>("create_file", { parent, name }),
  rename: (path: string, newName: string) => invoke<string>("rename", { path, newName }),
  /** All-or-nothing; resolves to the pairs that undo it. */
  batchRename: (items: { path: string; newName: string }[]) => invoke<{ path: string; newName: string }[]>("batch_rename", { items }),
  deletePermanent: (paths: string[]) => invoke<void>("delete_permanent", { paths }),
  setAttributes: (path: string, readonly?: boolean, hidden?: boolean) =>
    invoke<void>("set_attributes", { path, readonly, hidden }),
  needsConfirmation: (paths: string[]) => invoke<boolean>("needs_confirmation", { paths }),
  folderSize: (path: string, job: number) => invoke<SizeInfo>("folder_size", { path, job }),
  hashFile: (path: string, job: number) => invoke<string>("hash_file", { path, job }),
  // native preview handlers hosted over the web view (rect in physical pixels, colours 0xRRGGBB)
  previewHandler: (path: string) => invoke<string>("preview_handler", { path }),
  previewShow: (path: string, rect: { x: number; y: number; w: number; h: number }, background: number, text: number) => invoke<void>("preview_show", { path, rect, background, text }),
  previewPlace: (rect: { x: number; y: number; w: number; h: number }) => invoke<void>("preview_place", { rect }),
  previewHide: () => invoke<void>("preview_hide"),
  statMany: (paths: string[]) => invoke<(RawEntry | null)[]>("stat_many", { paths }),
  recentItems: (limit: number) => invoke<{ path: string; isDir: boolean; opened: number }[]>("recent_items", { limit }),
  findDuplicates: (roots: string[], minSize: number, job: number) => invoke<DupGroup[]>("find_duplicates", { roots, minSize, job }),
  fileSecurity: (path: string) => invoke<FileSecurity>("file_security", { path }),
  ntfsInfo: (path: string) => invoke<NtfsInfo>("ntfs_info", { path }),
  readStream: (path: string, stream: string) => invoke<string>("read_stream", { path, stream }),
  unblockFile: (paths: string[]) => invoke<void>("unblock_file", { paths }),
  createHardLink: (existing: string, link: string) => invoke<string>("create_hard_link", { existing, link }),
  netShares: (server: string) => invoke<NetShare[]>("net_shares", { server }),
  networkComputers: () => invoke<ShellItem[]>("network_computers"),
  shellDevices: () => invoke<ShellItem[]>("shell_devices"),
  shellList: (id: string) => invoke<ShellItem[]>("shell_list", { id }),
  shellInfo: (id: string) => invoke<ShellItem>("shell_info", { id }),
  shellTransfer: (ids: string[], dest: string, moveItems: boolean) => invoke<boolean>("shell_transfer", { ids, dest, moveItems }),
  shellDelete: (ids: string[]) => invoke<boolean>("shell_delete", { ids }),
  shellNewFolder: (dest: string, name: string) => invoke<void>("shell_new_folder", { dest, name }),
  shellOpenCopy: (id: string) => invoke<string>("shell_open_copy", { id }),
  startupPaths: () => invoke<string[]>("startup_paths"),
  defaultManagerStatus: () => invoke<boolean>("default_manager_status"),
  setDefaultManager: (enabled: boolean, label: string) => invoke<boolean>("set_default_manager", { enabled, label }),
  setMenuTheme: (mode: string) => invoke<void>("set_menu_theme", { mode }),
  cancelJob: (job: number) => invoke<void>("cancel_job", { job }),
  watchDir: (key: string, path: string) => invoke<void>("watch_dir", { key, path }),
  unwatchDir: (key: string) => invoke<void>("unwatch_dir", { key }),

  knownFolders: () => invoke<KnownFolder[]>("known_folders"),
  drives: () => invoke<Drive[]>("drives"),
  appearance: () => invoke<SystemAppearance>("appearance"),
  recycle: (paths: string[]) => invoke<void>("recycle", { items: paths }),
  recycleList: () => invoke<RecycledItem[]>("recycle_list"),
  recycleRestore: (ids: string[]) => invoke<void>("recycle_restore", { ids }),
  recyclePurge: (ids: string[]) => invoke<void>("recycle_purge", { ids }),
  recycleEmpty: () => invoke<void>("recycle_empty"),
  recycleInfo: () => invoke<{ items: number; bytes: number }>("recycle_info"),
  clipboardSet: (paths: string[], cut: boolean, virtualItems = false) => invoke<void>("clipboard_set", { items: paths, cut, virtualItems }),
  clipboardClearCut: (sequence: number) => invoke<boolean>("clipboard_clear_cut", { sequence }),
  clipboardPasteVirtual: (dest: string, sequence: number) => invoke<boolean>("clipboard_paste_virtual", { dest, sequence }),
  clipboardGet: () => invoke<{ paths: string[]; cut: boolean; sequence: number } | null>("clipboard_get"),
  clipboardText: (text: string) => invoke<void>("clipboard_text", { text }),
  openPath: (path: string) => invoke<void>("open_path", { path }),
  openWith: (path: string) => invoke<void>("open_with", { path }),
  runAsAdmin: (path: string) => invoke<void>("run_as_admin", { path }),
  openInExplorer: (path: string) => invoke<void>("open_in_explorer", { path }),
  properties: (path: string) => invoke<void>("properties", { path }),
  propertiesMulti: (paths: string[]) => invoke<void>("properties_multi", { paths }),
  /** Retries an operation through Windows' elevated copy engine (UAC prompt). */
  elevatedOp: (op: "copy" | "move" | "recycle" | "delete" | "rename" | "newFolder", paths: string[], dest?: string, name?: string) =>
    invoke<void>("elevated_op", { op, paths, dest, name }),
  readLink: (path: string) => invoke<{ path: string; isDir: boolean; exists: boolean; arguments: string }>("read_link", { path }),
  shellMenu: (args: {
    folder: string;
    paths: string[];
    extended: boolean;
    point?: [number, number] | null;
    extras?: { id: string; label: string }[];
  }) =>
    invoke<MenuOutcome>("shell_menu", {
      folder: args.folder,
      items: args.paths,
      extended: args.extended,
      point: args.point ?? null,
      extras: args.extras ?? [],
    }),

  transferStart: (op: OpKind, sources: string[], dest: string) =>
    invoke<number>("transfer_start", { op, sources, dest }),
  transferAnswer: (id: number, answer: { choice: ConflictChoice; applyToAll: boolean } | ErrorChoice) =>
    invoke<void>("transfer_answer", { id, answer }),
  transferPause: (job: number) => invoke<boolean>("transfer_pause", { job }),
  transferResume: (job: number) => invoke<boolean>("transfer_resume", { job }),
  transferCancel: (job: number) => invoke<boolean>("transfer_cancel", { job }),
  /* archives — jobs report through the transfer events */
  archiveExtract: (path: string, dest: string, here: boolean) => invoke<number>("archive_extract", { path, dest, here }),
  archiveCopyOut: (paths: string[], dest: string) => invoke<number>("archive_copy_out", { paths, dest }),
  archiveCreate: (paths: string[], dest: string, name: string) => invoke<number>("archive_create", { paths, dest, name }),
  /** Extracts a file of a browsed ZIP to a temporary read-only copy; resolves to its path. */
  archiveOpenCopy: (path: string) => invoke<string>("archive_open_copy", { path }),

  newWindow: (path?: string, tab?: string, grab?: WindowGrab) => invoke<void>("new_window", { path, tab, grab }),
  tabGhostShow: (rgba: Uint8Array, at: { w: number; h: number; x: number; y: number }) =>
    invoke<boolean>("tab_ghost_show", rgba, { headers: { w: String(at.w), h: String(at.h), x: String(at.x), y: String(at.y) } }),
  tabGhostHide: () => invoke<void>("tab_ghost_hide"),
  tabDragOver: () => invoke<DragOver | null>("tab_drag_over"),
  appReady: (label: string) => invoke<void>("app_ready", { label }),
  previewText: (path: string, maxBytes: number) => invoke<{ text: string; truncated: boolean; binary: boolean }>("preview_text", { path, maxBytes }),

  // Everything (voidtools) — search and folder sizes; reject with kind "Unsupported" when it is not running
  everythingStatus: () => invoke<EverythingStatus>("everything_status"),
  everythingStart: () => invoke<void>("everything_start"),
  everythingSearch: (args: { query: string; scope: string | null; sort: EverythingSort; maxResults: number; matchCase?: boolean; regex?: boolean; attributes?: boolean }) =>
    invoke<EverythingResults>("everything_search", { args }),
  everythingFolderSizes: (dir: string) => invoke<Record<string, number>>("everything_folder_sizes", { dir }),
  everythingFolderSize: (path: string) => invoke<number | null>("everything_folder_size", { path }),
  // AUREL index, Windows Search, folder walk and content search
  indexConfigure: (settings: { enabled: boolean; roots: string[]; excluded: string[] }) => invoke<IndexStatus>("index_configure", { settings }),
  indexStatus: () => invoke<IndexStatus>("index_status"),
  indexRescan: () => invoke<void>("index_rescan"),
  indexSearch: (query: IndexQuery) => invoke<IndexResults>("index_search", { query }),
  windowsSearch: (text: string, scope: string, maxResults: number) => invoke<IndexResults | null>("windows_search", { text, scope, maxResults }),
  folderSearch: (query: IndexQuery, job: number) => invoke<IndexResults & { complete: boolean }>("folder_search", { query, job }),
  contentSearch: (args: { text: string; scope: string | null; maxResults: number; job: number }) => invoke<ContentResults>("content_search", { args }),
};

let jobSeq = Math.floor(Math.random() * 1e6);
export const nextJobId = () => ++jobSeq;
