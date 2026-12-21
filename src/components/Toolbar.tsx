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
  Search,
  TableProperties,
  X,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { goUp, navigate, newFolder, refresh, setView } from "../actions";
import { api } from "../ipc/api";
import { crumbs, isVirtual, type Crumb } from "../lib/path";
import { everythingReady, useSearch } from "../state/search";
import { useSettings, type ViewMode } from "../state/settings";
import { labelForPath } from "../state/system";
import { reportError, useUi } from "../state/ui";
import { currentPath, useWorkspace, type PaneId } from "../state/workspace";
import { DRAG_MIME, readDrag } from "./dnd";
import { dropOp, transfer } from "../actions";

const views: { id: ViewMode; icon: typeof List; label: string; key: string }[] = [
  { id: "icons", icon: LayoutGrid, label: "Icons", key: "Ctrl+1" },
  { id: "list", icon: List, label: "List", key: "Ctrl+2" },
  { id: "details", icon: TableProperties, label: "Details", key: "Ctrl+3" },
  { id: "columns", icon: Columns3, label: "Columns", key: "Ctrl+4" },
  { id: "gallery", icon: GalleryHorizontalEnd, label: "Gallery", key: "Ctrl+5" },
];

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

  // keep the current folder visible: when the trail is too long it is cut on the left
  const trail = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = trail.current;
    if (!el) return;
    const toEnd = () => (el.scrollLeft = el.scrollWidth);
    toEnd();
    const ro = new ResizeObserver(toEnd);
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
      reportError(e, "Can't find");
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
    <div ref={trail} className="breadcrumbs" onClick={(e) => e.target === e.currentTarget && setEditing(true)} title="Click to edit the path (Ctrl+L)">
      {list.map((c, i) => (
        <span key={c.path} className="crumb-wrap">
          {i > 0 && <ChevronRight size={13} className="crumb-sep" />}
          <button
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

function SearchField({ pane, tabId, query }: { pane: PaneId; tabId: string; query: string }) {
  const ref = useRef<HTMLInputElement>(null);
  const focusSearch = useUi((s) => s.focusSearch);
  const activePane = useWorkspace((s) => s.activePane);
  const everything = useSearch((s) => everythingReady(s.status));
  useEffect(() => {
    if (focusSearch && activePane === pane) ref.current?.focus();
  }, [focusSearch]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={`search${query ? " has-value" : ""}`}>
      <Search size={14} className="search-icon" />
      <input
        ref={ref}
        placeholder={everything ? "Search with Everything" : "Filter this folder"}
        title={everything ? "Searches this folder and its subfolders. Everything syntax works: ext:pdf  size:>100mb  dm:thisweek" : undefined}
        value={query}
        spellCheck={false}
        onChange={(e) => useWorkspace.getState().updateTab(pane, tabId, { query: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            useWorkspace.getState().updateTab(pane, tabId, { query: "" });
            ref.current?.blur();
          }
          if (e.key === "Enter" || e.key === "ArrowDown") ref.current?.blur();
          e.stopPropagation();
        }}
      />
      {query && (
        <button className="search-clear" onClick={() => useWorkspace.getState().updateTab(pane, tabId, { query: "" })} aria-label="Clear">
          <X size={12} strokeWidth={2.4} />
        </button>
      )}
    </div>
  );
}

export function Toolbar({ pane }: { pane: PaneId }) {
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
      <div className="tb-group nav">
        <button className="tb-btn" disabled={tab.index === 0} onClick={() => w().back(pane)} onContextMenu={(e) => historyMenu(e, -1)} title="Back (Alt+←)">
          <ChevronLeft size={19} />
        </button>
        <button
          className="tb-btn"
          disabled={tab.index >= tab.history.length - 1}
          onClick={() => w().forward(pane)}
          onContextMenu={(e) => historyMenu(e, 1)}
          title="Forward (Alt+→)"
        >
          <ChevronRight size={19} />
        </button>
        <button className="tb-btn" disabled={isVirtual(path)} onClick={() => goUp(pane)} title="Up one level (Alt+↑)">
          <ArrowUp size={16} />
        </button>
        <button className="tb-btn" onClick={() => refresh(pane)} title="Refresh (F5)">
          <RotateCw size={14} />
        </button>
      </div>
      <div className="address grow">
        <AddressBar pane={pane} path={path} />
      </div>
      <div className="tb-group">
        <button className="tb-btn" disabled={isVirtual(path)} onClick={() => void newFolder()} title="New folder (Ctrl+Shift+N)">
          <FolderPlus size={16} />
        </button>
        <div className="segmented" role="radiogroup" aria-label="View">
          {views.map((v) => (
            <button
              key={v.id}
              className={`seg${tab.view === v.id ? " on" : ""}`}
              onClick={() => setView(v.id, pane)}
              title={`${v.label} (${v.key})`}
              role="radio"
              aria-checked={tab.view === v.id}
            >
              <v.icon size={15} />
            </button>
          ))}
        </div>
        <button className={`tb-btn${showPreview ? " on" : ""}`} onClick={() => set({ showPreview: !showPreview })} title="Preview pane (Alt+P)">
          <PanelRight size={16} />
        </button>
      </div>
      <SearchField pane={pane} tabId={tab.id} query={tab.query} />
    </div>
  );
}
