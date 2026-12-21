/** Batch rename: computes new names for a list of items (pure, no I/O). */
import { t } from "../i18n";
import type { FileItem } from "../state/listing";
import { parent } from "./path";

export type RenameMode = "replace" | "add" | "pattern" | "case";
export type CaseKind = "lower" | "upper" | "title" | "sentence";

export interface RenameOptions {
  mode: RenameMode;
  find: string;
  replace: string;
  matchCase: boolean;
  regex: boolean;
  addText: string;
  addWhere: "before" | "after";
  /** Tokens: {name} original name, {n} counter, {date} modified date, {parent} folder name. */
  pattern: string;
  start: number;
  step: number;
  digits: number;
  caseKind: CaseKind;
  /** Apply to the extension too (off: only the part before the last dot changes). */
  includeExt: boolean;
}

export const defaultRenameOptions: RenameOptions = {
  mode: "replace",
  find: "",
  replace: "",
  matchCase: false,
  regex: false,
  addText: "",
  addWhere: "after",
  pattern: "{name} {n}",
  start: 1,
  step: 1,
  digits: 2,
  caseKind: "lower",
  includeExt: false,
};

export interface RenamePreview {
  item: FileItem;
  newName: string;
  changed: boolean;
  error?: string;
}

function splitName(item: FileItem, includeExt: boolean): [string, string] {
  if (includeExt || item.isDir) return [item.name, ""];
  const dot = item.name.lastIndexOf(".");
  return dot > 0 ? [item.name.slice(0, dot), item.name.slice(dot)] : [item.name, ""];
}

const pad = (n: number, digits: number) => (n < 0 ? "-" : "") + String(Math.abs(n)).padStart(digits, "0");
const isoDate = (ms: number) => {
  const d = new Date(ms || Date.now());
  return `${d.getFullYear()}-${pad(d.getMonth() + 1, 2)}-${pad(d.getDate(), 2)}`;
};

function changeCase(s: string, kind: CaseKind): string {
  switch (kind) {
    case "lower":
      return s.toLocaleLowerCase();
    case "upper":
      return s.toLocaleUpperCase();
    case "title":
      return s.toLocaleLowerCase().replace(/(^|[\s_\-.(\[])(\p{L})/gu, (_, a: string, b: string) => a + b.toLocaleUpperCase());
    case "sentence": {
      const l = s.toLocaleLowerCase();
      return l.replace(/\p{L}/u, (c) => c.toLocaleUpperCase());
    }
  }
}

/** Builds the regex for "replace" mode, or returns an error message. */
export function findRegex(o: RenameOptions): RegExp | string | null {
  if (!o.find) return null;
  try {
    const src = o.regex ? o.find : o.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(src, o.matchCase ? "gu" : "giu");
  } catch (e) {
    return t("Invalid regular expression: {error}", { error: (e as Error).message });
  }
}

const BAD_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

function nameError(name: string): string | undefined {
  if (!name.trim()) return t("The name can't be empty");
  if (BAD_CHARS.test(name)) return t("The name can't contain < > : \" / \\ | ? *");
  if (/[. ]$/.test(name)) return t("The name can't end with a space or a period");
  if (RESERVED.test(name.split(".")[0].trimEnd())) return t("Reserved name");
  if (name.length > 255) return t("The name is too long");
  return undefined;
}

/**
 * Computes the new names in the given order (the counter follows it). `existing` maps a lowercase
 * folder path to the lowercase names already in it (when known), to catch clashes with items that
 * are not being renamed.
 */
export function computeNames(items: FileItem[], o: RenameOptions, existing?: Map<string, Set<string>>): RenamePreview[] {
  const re = o.mode === "replace" ? findRegex(o) : null;
  const out: RenamePreview[] = items.map((item, i) => {
    const [stem, ext] = splitName(item, o.includeExt);
    let next = stem;
    switch (o.mode) {
      case "replace":
        if (re instanceof RegExp) next = stem.replace(re, o.regex ? o.replace : o.replace.replace(/\$/g, "$$$$"));
        break;
      case "add":
        next = o.addWhere === "before" ? o.addText + stem : stem + o.addText;
        break;
      case "pattern": {
        const n = pad(o.start + i * o.step, Math.max(1, Math.min(9, o.digits)));
        const folder = parent(item.path)?.split("\\").filter(Boolean).pop() ?? "";
        next = o.pattern.replace(/\{(name|n|date|parent)\}/gi, (_, k: string) => {
          switch (k.toLowerCase()) {
            case "name":
              return stem;
            case "n":
              return n;
            case "date":
              return isoDate(item.modified);
            default:
              return folder;
          }
        });
        break;
      }
      case "case":
        next = changeCase(stem, o.caseKind);
        break;
    }
    const newName = next + ext;
    return { item, newName, changed: newName !== item.name, error: newName !== item.name ? nameError(newName) : undefined };
  });

  // duplicates inside the batch, per folder (Windows names are case-insensitive)
  const renamedAway = new Set(items.map((i) => i.path.toLowerCase()));
  const seen = new Map<string, RenamePreview>();
  for (const p of out) {
    const dir = (parent(p.item.path) ?? "").toLowerCase();
    const key = dir + "\\" + p.newName.toLowerCase();
    const prev = seen.get(key);
    if (prev) {
      p.error ??= t("Two items would get this name");
      prev.error ??= t("Two items would get this name");
    } else seen.set(key, p);
    // an existing item that is not part of the batch
    if (p.changed && !p.error && existing?.get(dir)?.has(p.newName.toLowerCase())) {
      const other = (dir + "\\" + p.newName).toLowerCase().replace(/\\\\+/g, "\\");
      if (!renamedAway.has(other)) p.error = t("An item with this name already exists");
    }
  }
  return out;
}
