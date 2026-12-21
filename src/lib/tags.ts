/** Colour tags (Finder-style): any file or folder can carry several. Stored per path in the
 *  settings and moved along when AUREL renames or moves the item. */
import { t } from "../i18n";
import { useSettings } from "../state/settings";
import { setTagLabeler } from "./path";

export interface TagDef {
  id: string;
  color: string;
}

export const TAGS: TagDef[] = [
  { id: "red", color: "#ff453a" },
  { id: "orange", color: "#ff9f0a" },
  { id: "yellow", color: "#ffd60a" },
  { id: "green", color: "#30d158" },
  { id: "blue", color: "#0a84ff" },
  { id: "purple", color: "#bf5af2" },
  { id: "gray", color: "#8e8e93" },
];

const DEFAULT_NAMES = (): Record<string, string> => ({
  red: t("Red"),
  orange: t("Orange"),
  yellow: t("Yellow"),
  green: t("Green"),
  blue: t("Blue"),
  purple: t("Purple"),
  gray: t("Gray"),
});

export const tagName = (id: string) => useSettings.getState().tagNames[id] || DEFAULT_NAMES()[id] || id;
export const tagColor = (id: string) => TAGS.find((x) => x.id === id)?.color ?? "#8e8e93";

export const tagsOf = (path: string): string[] => useSettings.getState().tags[path.toLowerCase()] ?? [];

/** Paths carrying a tag (as stored: lower-case keys map back to the original spelling). */
export function pathsWithTag(id: string): string[] {
  const { tags, tagPaths } = useSettings.getState();
  return Object.entries(tags)
    .filter(([, ids]) => ids.includes(id))
    .map(([k]) => tagPaths[k] ?? k);
}

/** Adds the tag to every path, or removes it when all of them already have it. */
export function toggleTag(paths: string[], id: string) {
  const s = useSettings.getState();
  const tags = { ...s.tags };
  const tagPaths = { ...s.tagPaths };
  const all = paths.every((p) => (tags[p.toLowerCase()] ?? []).includes(id));
  for (const p of paths) {
    const k = p.toLowerCase();
    const cur = tags[k] ?? [];
    const next = all ? cur.filter((x) => x !== id) : cur.includes(id) ? cur : [...cur, id];
    if (next.length) {
      tags[k] = next;
      tagPaths[k] = p;
    } else {
      delete tags[k];
      delete tagPaths[k];
    }
  }
  s.set({ tags, tagPaths });
}

/** Keeps tags (of the item and of everything inside a folder) when it is renamed or moved. */
export function moveTags(from: string, to: string) {
  const s = useSettings.getState();
  const f = from.toLowerCase();
  let changed = false;
  const tags: Record<string, string[]> = {};
  const tagPaths: Record<string, string> = {};
  for (const [k, ids] of Object.entries(s.tags)) {
    const orig = s.tagPaths[k] ?? k;
    if (k === f || k.startsWith(f + "\\")) {
      const nk = to + orig.slice(from.length);
      tags[nk.toLowerCase()] = ids;
      tagPaths[nk.toLowerCase()] = nk;
      changed = true;
    } else {
      tags[k] = ids;
      tagPaths[k] = orig;
    }
  }
  if (changed) s.set({ tags, tagPaths });
}

/** Forgets tags of items that no longer exist. */
export function pruneTags(missing: string[]) {
  if (!missing.length) return;
  const s = useSettings.getState();
  const tags = { ...s.tags };
  const tagPaths = { ...s.tagPaths };
  for (const p of missing) {
    delete tags[p.toLowerCase()];
    delete tagPaths[p.toLowerCase()];
  }
  s.set({ tags, tagPaths });
}

setTagLabeler(tagName);
