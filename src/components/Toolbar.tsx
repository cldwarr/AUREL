import {
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Columns3,
  FolderPlus,
  GalleryHorizontalEnd,
  LayoutGrid,
  List,
  PanelRight,
  RotateCw,
  History,
  Search,
  SlidersHorizontal,
  TableProperties,
  X,
} from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { goUp, navigate, newFolder, refresh, setView } from "../actions";
import { api } from "../ipc/api";
import { crumbs, inArchive, isVirtual, type Crumb } from "../lib/path";
import { everythingReady, useSearch } from "../state/search";
import { useSettings, type ViewMode } from "../state/settings";
import { labelForPath } from "../state/system";
import { reportError, useUi } from "../state/ui";
import { currentPath, useWorkspace, type PaneId, type Tab } from "../state/workspace";
import { hasFilters } from "../lib/searchFilters";
import { DRAG_MIME, readDrag } from "./dnd";
import { Glass } from "./liquid/Glass";
import { Segmented } from "./liquid/controls";
import { dropOp, transfer } from "../actions";

import { t } from "../i18n";
const views: { id: ViewMode; icon: typeof List; label: string; key: string }[] = [
  { id: "icons", icon: LayoutGrid, label: t("Icons"), key: "Ctrl+1" },
  { id: "list", icon: List, label: t("List"), key: "Ctrl+2" },
  { id: "details", icon: TableProperties, label: t("Details"), key: "Ctrl+3" },
  { id: "columns", icon: Columns3, label: t("Columns"), key: "Ctrl+4" },
  { id: "gallery", icon: GalleryHorizontalEnd, label: t("Gallery"), key: "Ctrl+5" },
];

const viewOptions = views.map((v) => ({ value: v.id, label: <v.icon size={15} />, title: `${v.label} (${v.key})` }));

function useTab(pane: PaneId) {
  return useWorkspace((s) => {
    const p = s.panes[pane];
    return p.tabs.find((t) => t.id === p.active) ?? p.tabs[0];
  });
}

function AddressBar({ pane, path }: { pane: PaneId; path: string }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(path);
  const input = useRef<HTMLInputElement>(null);
  const focusAddress = useUi((s) => s.focusAddress);
  const activePane = useWorkspace((s) => s.activePane);
  const [dropOn, setDropOn] = useState<string | null>(null);

  useEffect(() => {
    if (focusAddress && activePane === pane) setEditing(true);
  }, [focusAddress]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (editing) {
      setValue(isVirtual(path) ? "" : path);
      requestAnimationFrame(() => input.current?.select());
    }
  }, [editing, path]);

  // keep the current folder visible: when the trail is too long, its first folders move into a "…" menu
  const trail = useRef<HTMLDivElement>(null);
  const openMenu = useUi((s) => s.openMenu);
  useLayoutEffect(() => {
    const el = trail.current;
    if (!el) return;
    const fit = () => {
      const [more, ...steps] = [...el.querySelectorAll<HTMLElement>(".crumb-wrap")];
      if (!more) return;
      more.hidden = true;
      for (const s of steps) s.hidden = false;
      for (let i = 0; i < steps.length - 1 && el.scrollWidth > el.clientWidth; i++) {
        more.hidden = false;
        steps[i].hidden = true;
      }
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [path, editing]);

  const submit = async () => {
    const v = value.trim();
    if (!v) return setEditing(false);
    try {
      const r = await api.resolvePath(v, isVirtual(path) ? undefined : path);
      setEditing(false);
      if (r.isDir) navigate(r.path, pane);
      else await api.openPath(r.path);
    } catch (e) {
      reportError(e, t("Can't find"));
    }
  };

  if (editing) {
    return (
      <input
        ref={input}
        className="address-input"
        value={value}
        spellCheck={false}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => setEditing(false)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void submit();
          if (e.key === "Escape") setEditing(false);
          e.stopPropagation();
        }}
      />
    );
  }

  const list: Crumb[] = crumbs(path, labelForPath);
  return (
    <div ref={trail} className="breadcrumbs" onClick={(e) => e.target === e.currentTarget && setEditing(true)} title={t("Click to edit the path (Ctrl+L)")}>
      <span className="crumb-wrap" hidden>
        <button
          className="crumb"
          aria-label={t("Show the folders above")}
          title={t("Show the folders above")}
          onClick={(e) => {
            const steps = [...trail.current!.querySelectorAll<HTMLElement>(".crumb-wrap")].slice(1);
            const r = e.currentTarget.getBoundingClientRect();
            openMenu({ x: r.left, y: r.bottom + 6, items: list.filter((_, i) => steps[i]?.hidden).reverse().map((c) => ({ id: c.path, label: c.label, run: () => navigate(c.path, pane) })) });
          }}
        >
          …
        </button>
      </span>
      {list.map((c, i) => (
        <span key={c.path} className="crumb-wrap">
          {i > 0 && <ChevronRight size={13} className="crumb-sep" />}
          <button
            data-drop-path={isVirtual(c.path) ? undefined : c.path}
            className={`crumb${i === list.length - 1 ? " current" : ""}${dropOn === c.path ? " drop" : ""}`}
            onClick={() => navigate(c.path, pane)}
            onAuxClick={(e) => e.button === 1 && useWorkspace.getState().newTab(pane, c.path, { background: true })}
            onDragOver={(e) => {
              if (!isVirtual(c.path) && e.dataTransfer.types.includes(DRAG_MIME)) {
                e.preventDefault();
                setDropOn(c.path);
              }
            }}
            onDragLeave={() => setDropOn(null)}
            onDrop={(e) => {
              e.preventDefault();
              setDropOn(null);
              const d = readDrag(e.dataTransfer);
              if (d) void transfer(dropOp(d.paths, c.path, e), d.paths, c.path, pane);
            }}
          >
            {c.label}
          </button>
        </span>
      ))}
      <span className="crumb-fill" onClick={() => setEditing(true)} />
    </div>
  );
}

function SearchField({ pane, tab }: { pane: PaneId; tab: Tab }) {
  const ref = useRef<HTMLInputElement>(null);
  const focusSearch = useUi((s) => s.focusSearch);
  const activePane = useWorkspace((s) => s.activePane);
  const everything = useSearch((s) => everythingReady(s.status));
  const history = useSearch((s) => s.history);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(-1);
  const query = tab.query;
  const filtersOn = hasFilters(tab.filters);
  useEffect(() => {
    if (focusSearch && activePane === pane) ref.current?.focus();
  }, [focusSearch]); // eslint-disable-line react-hooks/exhaustive-deps
  const update = (patch: Partial<Tab>) => useWorkspace.getState().updateTab(pane, tab.id, patch);
  const q = query.trim().toLowerCase();
  const suggestions = open ? history.filter((h) => h.toLowerCase() !== q && (!q || h.toLowerCase().includes(q))).slice(0, 8) : [];
  const pick = (s: string) => {
    update({ query: s });
    useSearch.getState().remember(s);
    setOpen(false);
    ref.current?.blur();
  };
  return (
    <div className={`search${query ? " has-value" : ""}`} data-glass-host="">
      <Glass look="field" />
      <Search size={14} className="search-icon" />
      <input
        ref={ref}
        placeholder={everything ? t("Search with Everything") : t("Filter this folder")}
        title={everything ? t("Searches this folder and its subfolders. Everything syntax works: ext:pdf  size:>100mb  dm:thisweek") : undefined}
        value={query}
        spellCheck={false}
        role="combobox"
        aria-expanded={suggestions.length > 0}
        aria-autocomplete="list"
        onFocus={() => {
          setOpen(true);
          setHi(-1);
        }}
        onBlur={() => {
          setOpen(false);
          useSearch.getState().remember(query);
        }}
        onChange={(e) => {
          update({ query: e.target.value });
          setOpen(true);
          setHi(-1);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape") {
            if (suggestions.length) return setOpen(false);
            update({ query: "", filters: undefined, searchOpen: false });
            ref.current?.blur();
          } else if (e.key === "ArrowDown" && suggestions.length) {
            e.preventDefault();
            setHi((i) => Math.min(suggestions.length - 1, i + 1));
          } else if (e.key === "ArrowUp" && suggestions.length) {
            e.preventDefault();
            setHi((i) => Math.max(-1, i - 1));
          } else if (e.key === "Enter") {
            if (hi >= 0 && suggestions[hi]) return pick(suggestions[hi]);
            useSearch.getState().remember(query);
            ref.current?.blur();
          } else if (e.key === "ArrowDown") ref.current?.blur();
        }}
      />
      <button
        className={`search-filter${filtersOn || tab.searchOpen ? " on" : ""}`}
        onClick={() => update({ searchOpen: !(tab.searchOpen || filtersOn), ...(tab.searchOpen || filtersOn ? { filters: undefined } : {}) })}
        title={t("Filters: kind, size, date")}
        aria-label={t("Filters: kind, size, date")}
        aria-pressed={filtersOn || !!tab.searchOpen}
      >
        <SlidersHorizontal size={12} />
      </button>
      {query && (
        <button className="search-clear" onClick={() => update({ query: "" })} aria-label={t("Clear")}>
          <X size={12} strokeWidth={2.4} />
        </button>
      )}
      {suggestions.length > 0 && (
        <div
          className="search-history"
          role="listbox"
          onMouseDown={(e) => e.preventDefault()}
          data-glass-host=""
          // fixed, so the toolbar (which clips its overflow in narrow panes) can't cut it off
          style={(() => {
            const r = ref.current?.getBoundingClientRect();
            return r ? { top: r.bottom + 6, right: Math.max(8, window.innerWidth - r.right), width: Math.max(r.width, 260) } : undefined;
          })()}
        >
          <Glass look="panel" />
          <div className="sh-title muted">{t("Recent searches")}</div>
          {suggestions.map((s, i) => (
            <div key={s} role="option" aria-selected={i === hi} className={`sh-item${i === hi ? " active" : ""}`} onClick={() => pick(s)} onMouseEnter={() => setHi(i)}>
              <History size={12} className="muted" />
              <span className="truncate grow">{s}</span>
              <button
                className="sh-remove"
                aria-label={t("Remove from history")}
                title={t("Remove from history")}
                onClick={(e) => {
                  e.stopPropagation();
                  useSearch.getState().forget(s);
                }}
              >
                <X size={11} />
              </button>
            </div>
          ))}
          <button className="link small sh-clear" onClick={() => useSearch.getState().clearHistory()}>
            {t("Clear search history")}
          </button>
        </div>
      )}
    </div>
  );
}

export const Toolbar = memo(function Toolbar({ pane }: { pane: PaneId }) {
  const tab = useTab(pane);
  const path = currentPath(tab);
  const showPreview = useSettings((s) => s.showPreview);
  const set = useSettings((s) => s.set);
  const w = useWorkspace.getState;
  const openMenu = useUi((s) => s.openMenu);

  const historyMenu = (e: React.MouseEvent, dir: -1 | 1) => {
    e.preventDefault();
    const items = [];
    for (let i = tab.index + dir; i >= 0 && i < tab.history.length && items.length < 15; i += dir) {
      const idx = i;
      const p = tab.history[i];
      items.push({ id: String(i), label: crumbs(p, labelForPath).slice(-1)[0]?.label ?? p, run: () => w().goHistory(pane, idx) });
    }
    if (items.length) openMenu({ x: e.clientX, y: e.clientY, items });
  };

  return (
    <div className="toolbar">
      <div className="tb-group nav glass-group" role="toolbar" aria-label={t("Navigation")} data-glass-host="">
        <Glass look="control" />
        <button className="tb-btn" disabled={tab.index === 0} onClick={() => w().back(pane)} onContextMenu={(e) => historyMenu(e, -1)} title={t("Back (Alt+←)")}>
          <ChevronLeft size={19} />
        </button>
        <button
          className="tb-btn"
          disabled={tab.index >= tab.history.length - 1}
          onClick={() => w().forward(pane)}
          onContextMenu={(e) => historyMenu(e, 1)}
          title={t("Forward (Alt+→)")}
        >
          <ChevronRight size={19} />
        </button>
        <button className="tb-btn" disabled={isVirtual(path)} onClick={() => goUp(pane)} title={t("Up one level (Alt+↑)")}>
          <ArrowUp size={16} />
        </button>
        <button className="tb-btn" onClick={() => refresh(pane)} title={t("Refresh (F5)")}>
          <RotateCw size={14} />
        </button>
      </div>
      <div className="address grow" data-glass-host="">
        <Glass look="field" />
        <AddressBar pane={pane} path={path} />
      </div>
      <div className="tb-group">
        <div className="glass-group" data-glass-host="">
          <Glass look="control" />
          <button className="tb-btn" disabled={isVirtual(path) || inArchive(path)} onClick={() => void newFolder()} title={t("New folder (Ctrl+Shift+N)")}>
            <FolderPlus size={16} />
          </button>
        </div>
        <Segmented label={t("View")} value={tab.view} onChange={(v) => setView(v, pane)} options={viewOptions} />
        <div className="glass-group" data-glass-host="">
          <Glass look="control" />
          <button className={`tb-btn${showPreview ? " on" : ""}`} onClick={() => set({ showPreview: !showPreview })} title={t("Preview pane (Alt+P)")}>
            <PanelRight size={16} />
          </button>
        </div>
      </div>
      <SearchField pane={pane} tab={tab} />
    </div>
  );
});
