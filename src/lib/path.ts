
import { t } from "../i18n";/** Windows path helpers (display paths, no `\\?\` prefix). */

export const VIRTUAL = {
  thisPC: "::thispc",
  recycle: "::recycle",
  network: "::network",
  recent: "::recent",
} as const;

export const isVirtual = (p: string) => p.startsWith("::");
/** Shell-namespace folders and files (phones and cameras over MTP): "::shell:" + parsing name. */
export const SHELL_PREFIX = "::shell:";
export const isShellPath = (p: string) => p.startsWith(SHELL_PREFIX);
export const shellId = (p: string) => (isShellPath(p) ? p.slice(SHELL_PREFIX.length) : p);
export const shellPath = (id: string) => SHELL_PREFIX + id;
/** Names and parents of shell items seen so far (their ids can't be split like paths). */
const shellMeta = new Map<string, { name: string; parent: string }>();
export const rememberShell = (path: string, name: string, parentPath: string) => shellMeta.set(path, { name, parent: parentPath });
export const shellName = (p: string) => shellMeta.get(p)?.name;
/** `\\server` (the list of a server's shares). */
export const isServerRoot = (p: string) => /^\\\\[^\\]+\\?$/.test(p);

/** Virtual locations that list real files (Recent, a tag): normal views with a Location column. */
export const isItemList = (p: string) => p === VIRTUAL.recent || p.startsWith("::tag:");
export const tagPath = (id: string) => `::tag:${id}`;
let tagLabel: (id: string) => string = (id) => id;
/** Lets the tag module name tag locations without a circular import. */
export const setTagLabeler = (f: (id: string) => string) => (tagLabel = f);

export function join(dir: string, name: string): string {
  return dir.endsWith("\\") ? dir + name : `${dir}\\${name}`;
}

export function basename(p: string): string {
  const t = p.replace(/[\\/]+$/, "");
  if (/^[a-zA-Z]:$/.test(t)) return t + "\\";
  const i = t.lastIndexOf("\\");
  return i >= 0 ? t.slice(i + 1) : t;
}

export function parent(p: string): string | null {
  if (isShellPath(p)) return shellMeta.get(p)?.parent ?? VIRTUAL.thisPC;
  if (isVirtual(p)) return null;
  const t = p.replace(/[\\/]+$/, "");
  if (/^[a-zA-Z]:$/.test(t)) return VIRTUAL.thisPC;
  if (t.startsWith("\\\\")) {
    const parts = t.slice(2).split("\\");
    if (parts.length === 2) return "\\\\" + parts[0];
    if (parts.length < 2) return VIRTUAL.network;
  }
  const i = t.lastIndexOf("\\");
  if (i < 0) return null;
  const up = t.slice(0, i);
  return /^[a-zA-Z]:$/.test(up) ? up + "\\" : up;
}

export interface Crumb {
  label: string;
  path: string;
}

export function crumbs(p: string, labelFor?: (path: string) => string | undefined): Crumb[] {
  if (isShellPath(p)) {
    const out: Crumb[] = [];
    let cur: string | null = p;
    for (let i = 0; cur && isShellPath(cur) && i < 64; i++, cur = parent(cur)) out.unshift({ label: shellName(cur) ?? basename(shellId(cur)), path: cur });
    if (cur && isVirtual(cur)) out.unshift({ label: virtualLabel(cur), path: cur });
    else if (cur) return [...crumbs(cur, labelFor), ...out];
    return out;
  }
  if (isVirtual(p)) return [{ label: virtualLabel(p), path: p }];
  const out: Crumb[] = [];
  let cur: string | null = p.replace(/[\\/]+$/, "") || p;
  if (/^[a-zA-Z]:$/.test(cur)) cur += "\\";
  while (cur && !isVirtual(cur)) {
    out.unshift({ label: labelFor?.(cur) ?? displayName(cur), path: cur });
    cur = parent(cur);
  }
  if (cur) out.unshift({ label: virtualLabel(cur), path: cur });
  return out;
}

export function displayName(p: string): string {
  if (/^[a-zA-Z]:\\?$/.test(p)) return `${t("Local Disk")} (${p.slice(0, 2).toUpperCase()})`;
  return basename(p);
}

export function virtualLabel(p: string): string {
  switch (p) {
    case VIRTUAL.thisPC:
      return t("This PC");
    case VIRTUAL.recycle:
      return t("Recycle Bin");
    case VIRTUAL.network:
      return t("Network");
    case VIRTUAL.recent:
      return t("Recent");
    default:
      if (isShellPath(p)) return shellName(p) ?? basename(shellId(p));
      return p.startsWith("::tag:") ? tagLabel(p.slice(6)) : p;
  }
}

export function samePath(a: string, b: string): boolean {
  const n = (s: string) => s.replace(/[\\/]+$/, "").toLowerCase();
  return n(a) === n(b);
}

export function isWithin(child: string, ancestor: string): boolean {
  const c = child.toLowerCase().replace(/[\\/]+$/, "");
  const a = ancestor.toLowerCase().replace(/[\\/]+$/, "");
  return c === a || c.startsWith(a + "\\");
}

export function volumeOf(p: string): string {
  if (p.startsWith("\\\\")) {
    const parts = p.slice(2).split("\\");
    return `\\\\${parts[0]}\\${parts[1] ?? ""}`.toLowerCase();
  }
  return p.slice(0, 2).toLowerCase();
}

export function extOf(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(i + 1).toLowerCase() : "";
}

export function stem(name: string): string {
  const i = name.lastIndexOf(".");
  return i > 0 ? name.slice(0, i) : name;
}

/* ---------- archives ---------- */

const ARCHIVE_RE = /^(.*?\.zip)(?:\\(.*))?$/i;

/** For an item inside a ZIP (`D:\a.zip\docs\b.txt`): the archive file. The archive file itself is not inside. */
export function archiveOf(p: string): string | null {
  const m = ARCHIVE_RE.exec(p);
  return m && m[2] ? m[1] : null;
}

/** For a folder being shown: true when it is a ZIP or a folder inside one (browsed read-only). */
export function inArchive(p: string): boolean {
  return ARCHIVE_RE.test(p);
}

/** Archive formats AUREL can extract, by file name. */
export function isArchiveName(name: string): boolean {
  return /\.(zip|7z|tar|tgz|tbz2?|txz|tar\.(gz|bz2|xz))$/i.test(name);
}
