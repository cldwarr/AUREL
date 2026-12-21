import { Channel, invoke } from "@tauri-apps/api/core";
import type {
  EverythingResults,
  EverythingSort,
  EverythingStatus,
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
  keyState: () => invoke<{ ctrl: boolean; shift: boolean; alt: boolean }>("key_state"),
  setBackdrop: (kind: "acrylic" | "mica" | "none") => invoke<boolean>("set_backdrop", { kind }),
  thumbCacheSize: () => invoke<number>("thumb_cache_size"),
  thumbCacheClear: () => invoke<number>("thumb_cache_clear"),
  listSubdirs: (path: string, includeHidden: boolean) => invoke<RawEntry[]>("list_subdirs", { path, includeHidden }),
  stat: (path: string) => invoke<RawEntry>("stat", { path }),
  details: (path: string) => invoke<Details>("details", { path }),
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
  clipboardSet: (paths: string[], cut: boolean) => invoke<void>("clipboard_set", { items: paths, cut }),
  clipboardGet: () => invoke<{ paths: string[]; cut: boolean } | null>("clipboard_get"),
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

  newWindow: (path?: string) => invoke<void>("new_window", { path }),
  appReady: (label: string) => invoke<void>("app_ready", { label }),
  previewText: (path: string, maxBytes: number) => invoke<{ text: string; truncated: boolean; binary: boolean }>("preview_text", { path, maxBytes }),

  // Everything (voidtools) — search and folder sizes; reject with kind "Unsupported" when it is not running
  everythingStatus: () => invoke<EverythingStatus>("everything_status"),
  everythingSearch: (args: { query: string; scope: string | null; sort: EverythingSort; maxResults: number; matchCase?: boolean; regex?: boolean; attributes?: boolean }) =>
    invoke<EverythingResults>("everything_search", { args }),
  everythingFolderSizes: (dir: string) => invoke<Record<string, number>>("everything_folder_sizes", { dir }),
  everythingFolderSize: (path: string) => invoke<number | null>("everything_folder_size", { path }),
};

let jobSeq = Math.floor(Math.random() * 1e6);
export const nextJobId = () => ++jobSeq;
