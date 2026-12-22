import { ArrowRight, Command, CornerDownLeft, Search, SquareStack } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { copyPaths, goUp, invertSelection, navigate, newFolder, newTextFile, openInNewWindow, openItem, paste, refresh, selectAll, setView, toggleHidden } from "../actions";
import { t } from "../i18n";
import { api } from "../ipc/api";
import { indexFilters, NO_FILTERS } from "../lib/searchFilters";
import { basename, extOf, isVirtual, parent, VIRTUAL, virtualLabel } from "../lib/path";
import { recentEntries } from "../lib/recent";
import { rank, score } from "../lib/fuzzy";
import type { FileItem } from "../state/listing";
import { everythingReady, indexReady, toSearchItem } from "../state/search";
import { useSelection } from "../state/selection";
import { settings } from "../state/settings";
import { knownLabel, labelForPath, resolveLink, sys } from "../state/system";
import { reportError, ui, useUi } from "../state/ui";
import { currentPath, ws } from "../state/workspace";
import { FileIcon } from "./FileIcon";
import { Glass } from "./liquid/Glass";

interface Entry {
  id: string;
  group: string;
  label: string;
  sub?: string;
  keys?: string;
  icon: ReactNode;
  /** `reveal`: Ctrl+Enter — show a file in its folder, open a folder in a new tab */
  run: (reveal: boolean) => void;
}

const FILES = 12;
/** Asked from the index, newest first; the best names of these are shown. */
const CANDIDATES = 600;
/** Places full of files nobody looks for by name. */
const NOISE = /\\(\.[^\\]+|appdata|node_modules|\$recycle\.bin|windows|programdata)(\\|$)/i;

const asItem = (path: string, isDir: boolean): FileItem => {
  const name = basename(path) || path;
  return { name, path, isDir, size: 0, modified: 0, created: 0, attrs: 0, link: 0, ext: isDir ? "" : extOf(name), hidden: false, system: false };
};

/** Shows an item in its folder, selected. */
function revealItem(path: string) {
  const dir = parent(path);
  if (!dir) return;
  const pane = ws().activePane;
  const tab = ws().panes[pane].active;
  navigate(dir, pane);
  window.setTimeout(() => useSelection.getState().setMany(tab, [path]), 0);
}

function openPlace(path: string, newTab: boolean) {
  if (newTab) ws().newTab(ws().activePane, path);
  else navigate(path);
}

const labelOf = (path: string) => labelForPath(path) ?? (isVirtual(path) ? virtualLabel(path) : basename(path) || path);

function place(group: string, path: string, label = labelOf(path), icon?: ReactNode): Entry {
  return {
    id: `${group}:${path}`,
    group,
    label,
    sub: isVirtual(path) ? undefined : path,
    icon: icon ?? <FileIcon item={asItem(path, true)} size={18} />,
    run: (tab) => openPlace(path, tab),
  };
}

function places(): Entry[] {
  const s = settings();
  const group = t("Places");
  const out: Entry[] = [];
  for (const l of [...s.favorites, ...s.sections.flatMap((x) => x.items)]) {
    const path = resolveLink(l.path);
    if (path && !l.file) out.push(place(group, path, l.label ?? (l.path.startsWith("known:") ? knownLabel(l.path.slice(6)) : undefined)));
  }
  for (const d of sys().drives) out.push(place(group, d.path));
  for (const v of [VIRTUAL.recent, VIRTUAL.thisPC, VIRTUAL.recycle, VIRTUAL.network]) out.push(place(group, v, undefined, <ArrowRight size={16} />));
  const seen = new Set<string>();
  return out.filter((e) => !seen.has(e.id.toLowerCase()) && seen.add(e.id.toLowerCase()));
}

function openTabs(): Entry[] {
  const w = ws();
  const group = t("Open tabs");
  const panes = w.dual ? (["left", "right"] as const) : (["left"] as const);
  return panes.flatMap((pane) =>
    w.panes[pane].tabs
      .filter((x) => !(pane === w.activePane && x.id === w.panes[pane].active))
      .map((x) => ({
        id: `tab:${x.id}`,
        group,
        label: labelOf(currentPath(x)),
        sub: isVirtual(currentPath(x)) ? undefined : currentPath(x),
        icon: <SquareStack size={16} />,
        run: () => {
          ws().setActivePane(pane);
          ws().activateTab(pane, x.id);
        },
      })),
  );
}

function recents(): Entry[] {
  const group = t("Recent");
  return recentEntries()
    .slice(0, 60)
    .map((r) => {
      const e = place(group, r.path);
      if (r.isDir) return e;
      const item = asItem(r.path, false);
      return { ...e, label: item.name, icon: <FileIcon item={item} size={18} />, run: (reveal) => (reveal ? revealItem(r.path) : openItem(item)) };
    });
}

function commands(): Entry[] {
  const w = ws();
  const pane = w.activePane;
  const p = w.panes[pane];
  const tab = p.tabs.find((x) => x.id === p.active) ?? p.tabs[0];
  const path = currentPath(tab);
  const s = settings();
  const real = !isVirtual(path);
  const group = t("Commands");
  const c = (id: string, label: string, run: () => void, keys?: string): Entry => ({ id: `cmd:${id}`, group, label, keys, icon: <Command size={15} />, run });
  return [
    ...(real
      ? [
          c("folder", t("New Folder"), () => void newFolder(), "Ctrl+Shift+N"),
          c("text", t("New Text Document"), () => void newTextFile(), "Ctrl+Alt+N"),
          c("paste", t("Paste"), () => void paste(), "Ctrl+V"),
          c("path", t("Copy Path"), () => void copyPaths([path])),
          c("dupes", t("Find Duplicates in This Folder…"), () => ui().set({ duplicates: [path] })),
          c("explorer", t("Open in File Explorer"), () => void api.openInExplorer(path).catch((e) => reportError(e))),
        ]
      : []),
    c("tab", t("New Tab"), () => ws().newTab(pane, path), "Ctrl+T"),
    c("reopen", t("Reopen Closed Tab"), () => ws().reopenClosed(), "Ctrl+Shift+T"),
    c("window", t("Open in New Window"), () => openInNewWindow(path), "Ctrl+N"),
    c("dual", t("Dual pane"), () => ws().toggleDual(), "Ctrl+Shift+D"),
    c("up", t("Up one level"), () => goUp(pane), "Alt+↑"),
    c("refresh", t("Refresh"), () => refresh(pane), "F5"),
    c("all", t("Select All"), selectAll, "Ctrl+A"),
    c("invert", t("Invert Selection"), invertSelection, "Ctrl+I"),
    c("v-icons", t("View: {name}", { name: t("Icons") }), () => setView("icons", pane), "Ctrl+1"),
    c("v-details", t("View: {name}", { name: t("List") }), () => setView("details", pane), "Ctrl+2"),
    c("v-columns", t("View: {name}", { name: t("Columns") }), () => setView("columns", pane), "Ctrl+3"),
    c("v-gallery", t("View: {name}", { name: t("Gallery") }), () => setView("gallery", pane), "Ctrl+4"),
    c("v-list", t("View: {name}", { name: t("Compact List") }), () => setView("list", pane), "Ctrl+5"),
    c("hidden", s.showHidden ? t("Don't Show Hidden Items") : t("Show Hidden Items"), toggleHidden, "Ctrl+H"),
    c("preview", t("Preview pane"), () => s.set({ showPreview: !s.showPreview }), "Alt+P"),
    c("sidebar", t("Sidebar"), () => s.set({ sidebarVisible: !s.sidebarVisible }), "Ctrl+Alt+S"),
    c("theme-light", t("Theme: {name}", { name: t("Light") }), () => s.set({ theme: "light" })),
    c("theme-dark", t("Theme: {name}", { name: t("Dark") }), () => s.set({ theme: "dark" })),
    c("liquid", t("Window material: {name}", { name: "Liquid Glass" }), () => s.set({ glass: true, material: "liquid" })),
    c("acrylic", t("Window material: {name}", { name: t("Transparent") }), () => s.set({ glass: true, material: "acrylic" })),
    c("settings", t("Settings"), () => ui().set({ settingsOpen: true }), "Ctrl+,"),
  ];
}

/** Files and folders by name, from Everything or AUREL's index (whichever is there). */
async function findFiles(text: string): Promise<FileItem[]> {
  const q = { scope: null, sort: "modifiedDesc" as const, maxResults: CANDIDATES };
  let found: FileItem[] = [];
  if (everythingReady()) found = (await api.everythingSearch({ query: text, ...q })).items.map(toSearchItem);
  else if (indexReady()) found = (await api.indexSearch({ text, ...q, ...indexFilters(NO_FILTERS) })).items.map(toSearchItem);
  return found
    .map((f) => ({ f, s: score(f.name, text) - (NOISE.test(f.path) ? 50 : 0) }))
    .sort((a, b) => b.s - a.s)
    .slice(0, FILES)
    .map((e) => e.f);
}

const looksLikePath = (s: string) => /^([a-z]:|\\\\|~|%\w+%)/i.test(s);

/** Ctrl+K: one field that goes to a place, a tab or a recent file, finds a file or runs a command. */
export function CommandPalette() {
  const close = () => useUi.getState().set({ paletteOpen: false });
  const [text, setText] = useState("");
  const [hi, setHi] = useState(0);
  const [files, setFiles] = useState<{ for: string; items: FileItem[] }>({ for: "", items: [] });
  const list = useRef<HTMLDivElement>(null);
  // the lists do not change while the panel is open
  const all = useMemo(() => ({ tabs: openTabs(), places: places(), recents: recents(), commands: commands() }), []);
  const q = text.trim();

  useEffect(() => {
    if (q.length < 2 || looksLikePath(q)) return setFiles({ for: q, items: [] });
    let live = true;
    const id = window.setTimeout(() => {
      findFiles(q)
        .then((items) => live && setFiles({ for: q, items }))
        .catch(() => live && setFiles({ for: q, items: [] }));
    }, 110);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [q]);

  const entries = useMemo<Entry[]>(() => {
    if (!q) return [...all.tabs.slice(0, 5), ...all.recents.slice(0, 6), ...all.places.slice(0, 8), ...all.commands];
    const out: Entry[] = [];
    const known = new Set<string>();
    // a folder answers to its label and its real name ("Документы", "Documents"); each path is listed once
    const add = (l: Entry[], n: number) => {
      for (const e of rank(l, q, (x) => [x.label, x.sub && (q.includes("\\") ? x.sub : basename(x.sub))])) {
        const path = e.sub?.toLowerCase();
        if (n <= 0) break;
        if (path && known.has(path)) continue;
        if (path) known.add(path);
        out.push(e);
        n--;
      }
    };
    if (looksLikePath(q))
      out.push({
        id: "path",
        group: t("Go to"),
        label: q,
        icon: <ArrowRight size={16} />,
        run: (tab) =>
          void api
            .resolvePath(q)
            .then((r) => (r.isDir ? openPlace(r.path, tab) : tab ? revealItem(r.path) : openItem(asItem(r.path, false))))
            .catch((e) => reportError(e, t("Can't find"))),
      });
    add(all.tabs, 4);
    add(all.places, 6);
    add(all.recents, 5);
    add(all.commands, 6);
    for (const f of files.items) {
      if (known.has(f.path.toLowerCase())) continue;
      out.push({
        id: `file:${f.path}`,
        group: t("Files and folders"),
        label: f.name,
        sub: f.location,
        icon: <FileIcon item={f} size={18} />,
        run: (alt) => (alt && !f.isDir ? revealItem(f.path) : openItem(f, { newTab: alt })),
      });
    }
    return out;
  }, [q, all, files]);

  useEffect(() => setHi(0), [q]);
  const at = Math.min(hi, entries.length - 1);
  useEffect(() => {
    list.current?.querySelector(`[data-i="${at}"]`)?.scrollIntoView({ block: "nearest" });
  }, [at]);

  const pick = (e: Entry | undefined, alt: boolean) => {
    if (!e) return;
    close();
    e.run(alt);
  };

  return (
    <div className="scrim palette-scrim" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="dialog palette" role="dialog" aria-label={t("Quick open")} data-glass-host="">
        <Glass look="dialog" />
        <div className="palette-field">
          <Search size={17} />
          <input
            autoFocus
            value={text}
            spellCheck={false}
            placeholder={t("Go to a folder, find a file or run a command")}
            role="combobox"
            aria-expanded
            aria-controls="palette-list"
            aria-activedescendant={entries[at] ? `palette-${at}` : undefined}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              const n = entries.length;
              const ctrlK = (e.ctrlKey || e.metaKey) && e.code === "KeyK";
              if (e.key === "Escape" || ctrlK) close();
              else if (e.key === "ArrowDown") setHi(n ? (at + 1) % n : 0);
              else if (e.key === "ArrowUp") setHi(n ? (at - 1 + n) % n : 0);
              else if (e.key === "PageDown") setHi(Math.min(n - 1, at + 8));
              else if (e.key === "PageUp") setHi(Math.max(0, at - 8));
              else if (e.key === "Enter") pick(entries[at], e.ctrlKey);
              else if (e.key !== "Tab") return;
              e.preventDefault();
            }}
          />
        </div>
        <div className="palette-list" id="palette-list" role="listbox" aria-label={t("Quick open")} ref={list}>
          {entries.map((e, i) => (
            <div key={e.id} role="presentation">
              {entries[i - 1]?.group !== e.group && <div className="palette-group muted">{e.group}</div>}
              <div
                id={`palette-${i}`}
                data-i={i}
                role="option"
                aria-selected={i === at}
                className={`palette-item${i === at ? " active" : ""}`}
                onMouseMove={() => i !== at && setHi(i)}
                onClick={(ev) => pick(e, ev.ctrlKey)}
              >
                <span className="palette-icon">{e.icon}</span>
                <span className="truncate">{e.label}</span>
                {e.sub && <span className="truncate muted small grow">{e.sub}</span>}
                {e.keys && <kbd>{e.keys}</kbd>}
              </div>
            </div>
          ))}
          {entries.length === 0 && <div className="palette-empty muted">{q.length > 1 && files.for !== q ? t("Searching…") : t("No results for “{query}”", { query: q })}</div>}
        </div>
        <div className="palette-foot muted small">
          <span>
            <CornerDownLeft size={12} /> {t("Open")}
          </span>
          <span>
            <kbd>Ctrl</kbd> <CornerDownLeft size={12} /> {t("New tab or show in folder")}
          </span>
        </div>
      </div>
    </div>
  );
}
