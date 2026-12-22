import { useMemo } from "react";
import { hasFilters, matchesFilters, type SearchFilters } from "../lib/searchFilters";
import { kindLabel } from "../lib/filetypes";
import { useListing, type FileItem } from "./listing";
import { useSettings } from "./settings";
import { useTree } from "./tree";
import { samePath } from "../lib/path";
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
    ranks = new Map(sortByName(items).map((it, i) => [it, i]));
    nameRanks.set(items, ranks);
  }
  return ranks;
}

/** The last name order of big folders (folder → name → position). */
const orders = new Map<string, Map<string, number>>();
const BIG = 2000;

/**
 * Items by name. A big folder is sorted with the collator once; when it is read again (one file
 * changed, folder sizes arrived) the names it already had keep their order, and only new ones are
 * sorted and put in their places: a change in a 100k folder no longer freezes the window.
 */
function sortByName(items: FileItem[]): FileItem[] {
  const byName = (a: FileItem, b: FileItem) => collator.compare(a.name, b.name);
  if (items.length < BIG) return items.slice().sort(byName);
  const dir = items[0].path.slice(0, -items[0].name.length);
  const last = items[items.length - 1];
  // only listings of one folder: search results come from many
  if (last.path.slice(0, -last.name.length) !== dir || items[0].location) return items.slice().sort(byName);
  const old = orders.get(dir);
  const slots: (FileItem | undefined)[] = old ? new Array(old.size) : [];
  const fresh: FileItem[] = [];
  for (const it of items) {
    const i = old?.get(it.name);
    if (i === undefined) fresh.push(it);
    else slots[i] = it;
  }
  fresh.sort(byName);
  let out = fresh;
  if (fresh.length < items.length) {
    const known = slots.filter((x): x is FileItem => x !== undefined);
    out = [];
    let from = 0;
    for (const it of fresh) {
      let lo = from;
      let hi = known.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (byName(known[mid], it) <= 0) lo = mid + 1;
        else hi = mid;
      }
      for (; from < lo; from++) out.push(known[from]);
      out.push(it);
    }
    for (; from < known.length; from++) out.push(known[from]);
  }
  orders.delete(dir);
  orders.set(dir, new Map(out.map((it, i) => [it.name, i])));
  if (orders.size > 4) orders.delete(orders.keys().next().value!);
  return out;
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

/**
 * Visible, sorted items of a tab: its folder listing, or `source` (search results) when given.
 * `tree`: the items of folders opened in place follow their folder.
 */
export function useVisibleItems(tabId: string, sort: SortSpec, query: string, source?: FileItem[], filters?: SearchFilters, tree = false): FileItem[] {
  const listed = useListing((s) => s.byKey[tabId]?.items);
  const dir = useListing((s) => s.byKey[tabId]?.path);
  const branches = useTree((s) => (tree && !source && !query && dir && s.byTab[tabId] && samePath(s.byTab[tabId].root, dir) ? s.byTab[tabId].open : undefined));
  const items = source ?? listed;
  const showHidden = useSettings((s) => s.showHidden);
  const showSystem = useSettings((s) => s.showSystem);
  const foldersFirst = useSettings((s) => s.foldersFirst);
  return useMemo(() => {
    const how = { showHidden, showSystem, foldersFirst, sort, query: source ? "" : query, filters: source ? undefined : filters };
    let out = filterAndSort(items ?? [], how);
    if (branches) {
      const all: FileItem[] = [];
      const add = (list: FileItem[]) => {
        for (const it of list) {
          all.push(it);
          const branch = it.isDir ? branches[it.path.toLowerCase()] : undefined;
          if (branch) add(filterAndSort(branch.items, how));
        }
      };
      add(out);
      out = all;
    }
    visibleCache.set(tabId, out);
    return out;
  }, [items, showHidden, showSystem, foldersFirst, sort, query, tabId, source, filters, branches]);
}

export function displayName(item: FileItem, showExtensions: boolean): string {
  if (showExtensions || item.isDir || !item.ext) return item.name;
  return item.name.slice(0, item.name.length - item.ext.length - 1);
}
