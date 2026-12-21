import { useMemo } from "react";
import { hasFilters, matchesFilters, type SearchFilters } from "../lib/searchFilters";
import { kindLabel } from "../lib/filetypes";
import { useListing, type FileItem } from "./listing";
import { useSettings } from "./settings";
import type { SortSpec } from "./workspace";

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function compareItems(a: FileItem, b: FileItem, sort: SortSpec, foldersFirst: boolean): number {
  if (foldersFirst && sort.key !== "opened" && a.isDir !== b.isDir) return a.isDir ? -1 : 1;
  let r = 0;
  switch (sort.key) {
    case "name":
      r = collator.compare(a.name, b.name);
      break;
    case "modified":
      r = a.modified - b.modified;
      break;
    case "created":
      r = a.created - b.created;
      break;
    case "size":
      r = a.size - b.size;
      break;
    case "opened":
      r = (a.opened ?? 0) - (b.opened ?? 0);
      break;
    case "kind":
      r = collator.compare(kindLabel(a.ext, a.isDir, a.link), kindLabel(b.ext, b.isDir, b.link));
      break;
  }
  if (r === 0 && sort.key !== "name") r = collator.compare(a.name, b.name);
  return r * sort.dir;
}

/** Last computed visible order per tab — used by keyboard / range selection outside React. */
const visibleCache = new Map<string, FileItem[]>();
export const visibleOf = (tab: string) => visibleCache.get(tab) ?? [];

/** Collation rank of every item's name, computed once per listing. With it, every later sort
 *  (by date, size, kind, direction, filter) compares plain numbers instead of calling the
 *  collator ~n·log n times — 100k items re-sort in tens of milliseconds instead of ~600. */
const nameRanks = new WeakMap<FileItem[], Map<FileItem, number>>();
function nameRankOf(items: FileItem[]) {
  let ranks = nameRanks.get(items);
  if (!ranks) {
    const byName = items.slice().sort((a, b) => collator.compare(a.name, b.name));
    ranks = new Map(byName.map((it, i) => [it, i]));
    nameRanks.set(items, ranks);
  }
  return ranks;
}

function kindRanks(items: FileItem[]) {
  const labels = new Map<FileItem, string>();
  const distinct = new Set<string>();
  for (const it of items) {
    const l = kindLabel(it.ext, it.isDir, it.link);
    labels.set(it, l);
    distinct.add(l);
  }
  const order = new Map([...distinct].sort(collator.compare).map((l, i) => [l, i]));
  return (it: FileItem) => order.get(labels.get(it)!)!;
}

export function filterAndSort(items: FileItem[], opts: { showHidden: boolean; showSystem: boolean; foldersFirst: boolean; sort: SortSpec; query: string; filters?: SearchFilters }) {
  const f = hasFilters(opts.filters) ? opts.filters! : null;
  const q = opts.query.trim().toLowerCase();
  const out = items.filter((i) => {
    if (i.system && !opts.showSystem) return false;
    if (i.hidden && !opts.showHidden) return false;
    if (q && !i.name.toLowerCase().includes(q)) return false;
    if (f && !matchesFilters(i, f)) return false;
    return true;
  });
  const names = nameRankOf(items);
  const kind = opts.sort.key === "kind" ? kindRanks(out) : null;
  const primary = (it: FileItem): number => {
    switch (opts.sort.key) {
      case "modified":
        return it.modified;
      case "created":
        return it.created;
      case "size":
        return it.size;
      case "opened":
        return it.opened ?? 0;
      case "kind":
        return kind!(it);
      default:
        return 0;
    }
  };
  const dir = opts.sort.dir;
  const keyed = out.map((it) => ({ it, f: opts.foldersFirst && opts.sort.key !== "opened" && it.isDir ? 0 : 1, p: primary(it), n: names.get(it)! }));
  keyed.sort((a, b) => a.f - b.f || ((a.p - b.p || a.n - b.n) * dir));
  return keyed.map((k) => k.it);
}

/** Visible, sorted items of a tab: its folder listing, or `source` (search results) when given. */
export function useVisibleItems(tabId: string, sort: SortSpec, query: string, source?: FileItem[], filters?: SearchFilters): FileItem[] {
  const listed = useListing((s) => s.byKey[tabId]?.items);
  const items = source ?? listed;
  const showHidden = useSettings((s) => s.showHidden);
  const showSystem = useSettings((s) => s.showSystem);
  const foldersFirst = useSettings((s) => s.foldersFirst);
  return useMemo(() => {
    const out = filterAndSort(items ?? [], { showHidden, showSystem, foldersFirst, sort, query: source ? "" : query, filters: source ? undefined : filters });
    visibleCache.set(tabId, out);
    return out;
  }, [items, showHidden, showSystem, foldersFirst, sort, query, tabId, source, filters]);
}

export function displayName(item: FileItem, showExtensions: boolean): string {
  if (showExtensions || item.isDir || !item.ext) return item.name;
  return item.name.slice(0, item.name.length - item.ext.length - 1);
}
