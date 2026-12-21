/** Search filters (kind / size / date): Everything syntax for indexed search, and the same rules
 *  applied locally when filtering a folder without Everything. */
import { t } from "../i18n";
import type { FileItem } from "../state/listing";
import { categoryOf, extGroups } from "./filetypes";

export type KindFilter = "any" | "folder" | "document" | "image" | "video" | "audio" | "archive" | "code" | "app";
export type SizeFilter = "any" | "empty" | "tiny" | "small" | "medium" | "large" | "huge";
export type DateFilter = "any" | "today" | "yesterday" | "week" | "month" | "year" | "older";

export interface SearchFilters {
  kind: KindFilter;
  size: SizeFilter;
  date: DateFilter;
}

export const NO_FILTERS: SearchFilters = { kind: "any", size: "any", date: "any" };

export const hasFilters = (f?: SearchFilters) => !!f && (f.kind !== "any" || f.size !== "any" || f.date !== "any");

export const kindOptions = (): [KindFilter, string][] => [
  ["any", t("Any kind")],
  ["folder", t("Folders")],
  ["document", t("Documents")],
  ["image", t("Images")],
  ["video", t("Video")],
  ["audio", t("Audio")],
  ["archive", t("Archives")],
  ["code", t("Code")],
  ["app", t("Programs")],
];
export const sizeOptions = (): [SizeFilter, string][] => [
  ["any", t("Any size")],
  ["empty", t("Empty (0 bytes)")],
  ["tiny", t("Under 16 KB")],
  ["small", t("16 KB – 1 MB")],
  ["medium", t("1 – 128 MB")],
  ["large", t("128 MB – 1 GB")],
  ["huge", t("Over 1 GB")],
];
export const dateOptions = (): [DateFilter, string][] => [
  ["any", t("Any date")],
  ["today", t("Today")],
  ["yesterday", t("Yesterday")],
  ["week", t("Last 7 days")],
  ["month", t("Last 30 days")],
  ["year", t("Last 12 months")],
  ["older", t("Older than a year")],
];

const KB = 1024;
const MB = KB * 1024;
const GB = MB * 1024;
const SIZE: Record<Exclude<SizeFilter, "any">, [number, number]> = {
  empty: [0, 1],
  tiny: [0, 16 * KB],
  small: [16 * KB, MB],
  medium: [MB, 128 * MB],
  large: [128 * MB, GB],
  huge: [GB, Infinity],
};
const KIND_EXTS: Partial<Record<KindFilter, string[]>> = {
  document: [...extGroups.document, ...extGroups.pdf, ...extGroups.text],
  image: extGroups.image,
  video: extGroups.video,
  audio: extGroups.audio,
  archive: extGroups.archive,
  code: extGroups.code,
  app: extGroups.app,
};

/** [from, to) in ms since epoch, local time. */
function dateRange(d: Exclude<DateFilter, "any">, now = new Date()): [number, number] {
  const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const DAY = 86_400_000;
  switch (d) {
    case "today":
      return [day0, Infinity];
    case "yesterday":
      return [day0 - DAY, day0];
    case "week":
      return [day0 - 6 * DAY, Infinity];
    case "month":
      return [day0 - 29 * DAY, Infinity];
    case "year":
      return [new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()).getTime(), Infinity];
    case "older":
      return [-Infinity, new Date(now.getFullYear() - 1, now.getMonth(), now.getDate()).getTime()];
  }
}

const iso = (ms: number) => {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** Everything search terms for the filters (space = AND). */
export function everythingSyntax(f: SearchFilters): string {
  const out: string[] = [];
  if (f.kind === "folder") out.push("folder:");
  else if (f.kind !== "any") out.push("file:", "ext:" + KIND_EXTS[f.kind]!.join(";"));
  if (f.size !== "any") {
    if (f.kind === "any") out.push("file:");
    const [a, b] = SIZE[f.size];
    if (f.size === "empty") out.push("size:0");
    else if (b === Infinity) out.push(`size:>=${a}`);
    else out.push(`size:${a}..${b - 1}`);
  }
  if (f.date !== "any") {
    const [a, b] = dateRange(f.date);
    if (a !== -Infinity) out.push(`dm:>=${iso(a)}`);
    if (b !== Infinity) out.push(`dm:<${iso(b)}`);
  }
  return [...new Set(out)].join(" ");
}

/** The same filters, applied to listed items. */
export function matchesFilters(it: FileItem, f: SearchFilters): boolean {
  if (f.kind === "folder" && !it.isDir) return false;
  if (f.kind !== "any" && f.kind !== "folder") {
    if (it.isDir) return false;
    const cat = categoryOf(it.ext, false);
    const ok = f.kind === "document" ? cat === "document" || cat === "pdf" || cat === "text" : cat === f.kind;
    if (!ok) return false;
  }
  if (f.size !== "any") {
    if (it.isDir) return false;
    const [a, b] = SIZE[f.size];
    if (it.size < a || it.size >= b) return false;
  }
  if (f.date !== "any") {
    const [a, b] = dateRange(f.date);
    if (it.modified < a || it.modified >= b) return false;
  }
  return true;
}

/** The same filters as structured fields of an AUREL index query. */
export function indexFilters(f: SearchFilters): { foldersOnly?: boolean; filesOnly?: boolean; exts?: string[]; minSize?: number; maxSize?: number; modifiedFrom?: number; modifiedTo?: number } {
  const out: ReturnType<typeof indexFilters> = {};
  if (f.kind === "folder") out.foldersOnly = true;
  else if (f.kind !== "any") out.exts = KIND_EXTS[f.kind]!;
  if (f.size !== "any") {
    const [a, b] = SIZE[f.size];
    out.minSize = a;
    if (b !== Infinity) out.maxSize = b;
  }
  if (f.date !== "any") {
    const [a, b] = dateRange(f.date);
    if (a !== -Infinity) out.modifiedFrom = a;
    if (b !== Infinity) out.modifiedTo = b;
  }
  return out;
}
