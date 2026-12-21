/** Raw directory entry from Rust (single-letter keys keep 100k-entry listings small). */
export interface RawEntry {
  n: string; // name
  d: boolean; // is directory
  s: number; // size
  m: number; // modified (epoch ms)
  c: number; // created (epoch ms)
  a: number; // win32 attributes
  l: number; // link kind: 0 none, 1 symlink, 2 junction, 3 app exec link
}

export type ErrorKind =
  | "NotFound"
  | "PermissionDenied"
  | "AlreadyExists"
  | "InvalidName"
  | "Protected"
  | "Busy"
  | "Cancelled"
  | "NotADirectory"
  | "Unsupported"
  | "Io"
  | "Shell";

export interface FsError {
  kind: ErrorKind;
  message: string;
  path?: string;
}

export const ATTR = {
  READONLY: 0x1,
  HIDDEN: 0x2,
  SYSTEM: 0x4,
  DIRECTORY: 0x10,
  ARCHIVE: 0x20,
  REPARSE: 0x400,
  COMPRESSED: 0x800,
  OFFLINE: 0x1000,
  ENCRYPTED: 0x4000,
  PINNED: 0x80000,
  UNPINNED: 0x100000,
  RECALL_ON_DATA_ACCESS: 0x400000,
} as const;

export interface KnownFolder {
  id: "home" | "desktop" | "downloads" | "documents" | "pictures" | "music" | "videos";
  path: string;
}

export type DriveKind = "fixed" | "removable" | "network" | "optical" | "ram" | "unknown";

export interface Drive {
  path: string;
  letter: string;
  label: string;
  kind: DriveKind;
  fileSystem: string;
  total: number;
  free: number;
  ready: boolean;
}

export interface Details {
  path: string;
  name: string;
  is_dir: boolean;
  size: number;
  modified: number;
  created: number;
  accessed: number;
  attrs: number;
  readonly: boolean;
  hidden: boolean;
  system: boolean;
  link_target: string | null;
}

export interface SizeInfo {
  bytes: number;
  files: number;
  dirs: number;
  skipped: number;
}

export interface RecycledItem {
  id: string;
  name: string;
  originalFolder: string;
  deleted: number;
  size: number;
  isDir: boolean;
}

export interface SystemAppearance {
  accent: string;
  transparency: boolean;
  dark: boolean;
  mica: boolean;
}

export type MenuOutcome =
  | { type: "none" }
  | { type: "invoked" }
  | { type: "internal"; value: string }
  | { type: "extra"; value: string };

export type OpKind = "copy" | "move";
/** Kinds of background jobs shown in Transfers. */
export type JobOp = OpKind | "extract" | "compress";

export interface TransferProgress {
  phase: "preparing" | "running" | "paused" | "done";
  bytesDone: number;
  bytesTotal: number;
  itemsDone: number;
  itemsTotal: number;
  current: string;
  bytesPerSec: number;
  etaSecs: number | null;
}

export interface Conflict {
  source: string;
  target: string;
  name: string;
  is_dir: boolean;
  source_size: number;
  source_modified: number;
  target_size: number;
  target_modified: number;
}

export type ConflictChoice = "replace" | "skip" | "keepBoth" | "replaceIfNewer";
export type ErrorChoice = "retry" | "skip" | "skipAll" | "abort";

export interface TransferReport {
  completed: number;
  skipped: number;
  errors: FsError[];
  cancelled: boolean;
  created: string[];
  /** archive jobs: entries that were not written (links, unsafe paths) */
  skippedNames?: string[];
}

/* ---------- Everything (voidtools) ---------- */

export interface EverythingStatus {
  /** running and reachable */
  available: boolean;
  /** installed, running or not */
  installed: boolean;
  version: string;
  dbLoaded: boolean;
  /** "Index folder size" is enabled in Everything's options */
  folderSizes: boolean;
  fileSizes: boolean;
  datesModified: boolean;
  /** attributes are indexed: results can hide hidden/system files */
  attributes: boolean;
}

export type EverythingSort = "nameAsc" | "nameDesc" | "pathAsc" | "pathDesc" | "sizeAsc" | "sizeDesc" | "extensionAsc" | "extensionDesc" | "modifiedAsc" | "modifiedDesc";

export interface EverythingItem {
  name: string;
  parent: string;
  isDir: boolean;
  /** -1 = unknown */
  size: number;
  /** 0 = unknown */
  modified: number;
  /** 0 unless requested */
  attributes: number;
}

export interface EverythingResults {
  total: number;
  items: EverythingItem[];
}

/* ---------- AUREL index / Windows Search / content search ---------- */

export interface IndexStatus {
  enabled: boolean;
  state: "off" | "scanning" | "ready";
  entries: number;
  foldersScanned: number;
  roots: string[];
  excluded: string[];
  lastScanMs: number;
  scannedAt: number;
}

export interface IndexQuery {
  text: string;
  scope: string | null;
  foldersOnly?: boolean;
  filesOnly?: boolean;
  exts?: string[];
  minSize?: number;
  maxSize?: number;
  modifiedFrom?: number;
  modifiedTo?: number;
  maxResults: number;
  sort: EverythingSort;
}

export interface IndexResults extends EverythingResults {
  /** false: the folder is outside the indexed folders (nothing searched) */
  covered: boolean;
}

export interface ContentResults extends EverythingResults {
  sources: ("windows" | "aurel")[];
  scanned: number;
  incomplete: boolean;
}

export interface DupGroup {
  size: number;
  hash: string;
  files: { path: string; modified: number }[];
}

export interface DupProgress {
  phase: "scan" | "compare";
  files: number;
  hashed: number;
  toHash: number;
}

export interface AclEntry {
  account: string;
  sid: string;
  allow: boolean;
  level: "full" | "modify" | "readExecute" | "read" | "write" | "special";
  mask: number;
  inherited: boolean;
  scope: string;
}

export interface FileSecurity {
  owner: string;
  protected: boolean;
  entries: AclEntry[];
}

export interface NtfsInfo {
  streams: { name: string; size: number }[];
  linkCount: number;
  links: string[];
}

export interface ShellItem {
  name: string;
  id: string;
  isFolder: boolean;
  isFileSystem: boolean;
  size: number;
  modified: number;
}

export interface NetShare {
  name: string;
  path: string;
  remark: string;
  hidden: boolean;
  isDisk: boolean;
}
