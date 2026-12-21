/** Recently opened files and folders, as AUREL saw them (merged with Windows' Recent items in
 *  the Recent view). Kept in local storage, shared by every window. */
import { settings } from "../state/settings";

export interface RecentEntry {
  path: string;
  isDir: boolean;
  opened: number;
}

const KEY = "aurel.recent.v1";
const MAX = 200;

export function recentEntries(): RecentEntry[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => x && typeof x.path === "string") : [];
  } catch {
    return [];
  }
}

export function noteOpened(path: string, isDir: boolean) {
  // drive roots are always in the sidebar
  if (!settings().trackRecent || !path || path.startsWith("::") || /^[a-z]:\\?$/i.test(path)) return;
  const list = recentEntries().filter((e) => e.path.toLowerCase() !== path.toLowerCase());
  list.unshift({ path, isDir, opened: Date.now() });
  localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
}

export function forgetRecent(paths: string[]) {
  const drop = new Set(paths.map((p) => p.toLowerCase()));
  localStorage.setItem(KEY, JSON.stringify(recentEntries().filter((e) => !drop.has(e.path.toLowerCase()))));
}

export function clearRecent() {
  localStorage.removeItem(KEY);
}
