import { getCurrentWindow } from "@tauri-apps/api/window";
import { FolderOpen, Lock, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { refresh } from "../actions";
import { api } from "../ipc/api";
import { formatSize, plural } from "../lib/format";
import { basename, displayName, isVirtual, samePath, VIRTUAL, volumeOf } from "../lib/path";
import { useListing, type FileItem } from "../state/listing";
import { useSearch, type SearchResult, type SearchScope } from "../state/search";
import { useSelection, useTabSelection } from "../state/selection";
import { useSettings } from "../state/settings";
import { labelForPath, useSystem } from "../state/system";
import { useUi } from "../state/ui";
import { useVisibleItems } from "../state/view";
import { currentPath, useWorkspace, type PaneId, type Tab } from "../state/workspace";
import type { EverythingStatus } from "../ipc/types";
import { ColumnView } from "../views/ColumnView";
import { DetailsView } from "../views/DetailsView";
import { GalleryView } from "../views/GalleryView";
import { IconView } from "../views/IconView";
import { NetworkView, RecycleBinView, ThisPCView } from "../views/PlacesViews";
import { InfoPanel } from "./InfoPanel";
import { TabStrip } from "./TabStrip";
import { Toolbar } from "./Toolbar";

const windowLabel = getCurrentWindow().label;
const NO_ITEMS: FileItem[] = [];

function useActiveTab(pane: PaneId) {
  return useWorkspace((s) => {
    const p = s.panes[pane];
    return p.tabs.find((t) => t.id === p.active) ?? p.tabs[0];
  });
}

function StatusBar({ items, total, selected, path, loading, hiddenCount, search }: { items: FileItem[]; total: number; selected: FileItem[]; path: string; loading: boolean; hiddenCount: number; search?: SearchResult }) {
  const drive = useSystem((s) => s.drives.find((d) => !isVirtual(path) && volumeOf(d.path) === volumeOf(path)));
  const selSize = selected.reduce((a, i) => a + (i.isDir && !i.sizeKnown ? 0 : i.size), 0);
  return (
    <div className="statusbar tnum">
      <span>
        {selected.length > 0
          ? `${plural(selected.length, "item")} selected${selSize ? ` · ${formatSize(selSize)}` : ""} of ${items.length.toLocaleString()}`
          : plural(items.length, search ? "result" : "item")}
        {search && search.total > search.items.length && <span className="muted"> · first {search.items.length.toLocaleString()} of {search.total.toLocaleString()}</span>}
        {!search && hiddenCount > 0 && items.length !== total && <span className="muted"> · {hiddenCount.toLocaleString()} hidden</span>}
      </span>
      {loading && <span className="status-loading" />}
      <span className="grow" />
      {drive?.ready && drive.total > 0 && <span className="muted">{formatSize(drive.free)} available</span>}
    </div>
  );
}

function ErrorState({ message, kind, path, pane }: { message: string; kind: string; path: string; pane: PaneId }) {
  return (
    <div className="empty-state">
      {kind === "PermissionDenied" ? <Lock size={40} strokeWidth={1.2} /> : <FolderOpen size={40} strokeWidth={1.2} />}
      <div className="empty-title">{kind === "PermissionDenied" ? "Access denied" : kind === "NotFound" ? "This location doesn't exist" : "Can't open this location"}</div>
      <div className="muted empty-msg">{message}</div>
      <div className="empty-actions">
        <button className="btn" onClick={() => refresh(pane)}>
          <RefreshCw size={13} /> Try Again
        </button>
        {kind === "PermissionDenied" && (
          <button className="btn" onClick={() => api.openInExplorer(path)}>
            Open in File Explorer
          </button>
        )}
      </div>
    </div>
  );
}

/** Shown under the toolbar while the search field has text. */
function SearchBar({ pane, tab, path, ready, scope, result, status, useEv }: { pane: PaneId; tab: Tab; path: string; ready: boolean; scope: SearchScope; result?: SearchResult; status: EverythingStatus | null; useEv: boolean }) {
  const setScope = (scope: SearchScope) => useWorkspace.getState().updateTab(pane, tab.id, { scope });
  const label = labelForPath(path) ?? (displayName(path) || basename(path) || path);
  if (!ready)
    return (
      <div className="search-bar">
        <span className="muted">Filtering “{label}” by name</span>
        <span className="grow" />
        <span className="muted small">
          {!useEv ? "Everything search is turned off in Settings." : status?.available ? "Everything is still building its index…" : "Run Everything to search all subfolders and drives instantly."}
        </span>
      </div>
    );
  return (
    <div className="search-bar">
      <span className="muted">Search</span>
      <div className="segmented text" role="radiogroup" aria-label="Search scope">
        {!isVirtual(path) && (
          <button className={`seg${scope === "folder" ? " on" : ""}`} onClick={() => setScope("folder")} role="radio" aria-checked={scope === "folder"} title="This folder and all its subfolders">
            “{label}”
          </button>
        )}
        <button className={`seg${scope === "all" ? " on" : ""}`} onClick={() => setScope("all")} role="radio" aria-checked={scope === "all"} title="Every drive Everything indexes">
          All drives
        </button>
      </div>
      <span className="grow" />
      <span className="muted small tnum truncate">
        {result?.loading ? "Searching…" : result?.error ? result.error.message : result ? `${result.total.toLocaleString()} found · ${result.elapsedMs} ms` : ""}
      </span>
      <span className="ev-badge" title={`Results from Everything ${status?.version ?? ""}. Everything syntax works: ext:pdf  size:>100mb  dm:thisweek  *.log`}>
        Everything
      </span>
    </div>
  );
}

export function Pane({ pane }: { pane: PaneId }) {
  const tab = useActiveTab(pane);
  const path = currentPath(tab);
  const isActive = useWorkspace((s) => s.activePane === pane);
  const dual = useWorkspace((s) => s.dual);
  const listing = useListing((s) => s.byKey[tab.id]);
  const evStatus = useSearch((s) => s.status);
  const useEv = useSettings((s) => s.useEverything);
  const evReady = !!evStatus?.available && evStatus.dbLoaded && useEv;
  const q = tab.query.trim();
  const scope: SearchScope = isVirtual(path) ? "all" : (tab.scope ?? "folder");
  const searching = evReady && q.length > 0;
  const search = useSearch((s) => (searching ? s.byTab[tab.id] : undefined));
  const items = useVisibleItems(tab.id, tab.sort, tab.query, searching ? (search?.items ?? NO_ITEMS) : undefined);
  const sel = useTabSelection(tab.id);
  const showPreview = useSettings((s) => s.showPreview);
  const previewWidth = useSettings((s) => s.previewWidth);
  const setSettings = useSettings((s) => s.set);
  const [slow, setSlow] = useState(false);
  const lastPath = useRef<string>("");

  // load when the tab or its location changes
  useEffect(() => {
    if (!path) return;
    const l = useListing.getState().byKey[tab.id];
    const same = l && samePath(l.path, path);
    if (!same) {
      useSelection.getState().clear(tab.id);
      if (useUi.getState().renaming?.tab === tab.id) useUi.getState().set({ renaming: null });
    }
    void useListing.getState().load(tab.id, path, { soft: !!same });
    lastPath.current = path;
  }, [tab.id, path]);

  // search through Everything (debounced in the store)
  useEffect(() => {
    if (!searching) return useSearch.getState().clear(tab.id);
    useSearch.getState().run(tab.id, { query: q, scope, dir: path, sort: tab.sort });
  }, [searching, q, scope, path, tab.id, tab.sort]);

  // folder sizes from Everything's index, refreshed after every (re)load of the folder
  const folderSizes = evReady && !!evStatus?.folderSizes;
  useEffect(() => {
    if (!folderSizes || isVirtual(path) || !listing || listing.loading || listing.error) return;
    let live = true;
    api
      .everythingFolderSizes(path)
      .then((sizes) => live && useListing.getState().applyFolderSizes(tab.id, path, sizes))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [folderSizes, path, tab.id, listing?.version, listing?.loading]); // eslint-disable-line react-hooks/exhaustive-deps

  // watch the visible folder for changes
  useEffect(() => {
    const key = `${windowLabel}:${pane}`;
    if (path && !isVirtual(path)) void api.watchDir(key, path);
    else void api.unwatchDir(key);
  }, [path, pane]);

  useEffect(() => {
    if (!listing?.loading) return setSlow(false);
    const t = window.setTimeout(() => setSlow(true), 350);
    return () => clearTimeout(t);
  }, [listing?.loading]);

  const selectedItems = sel.selected.size ? items.filter((i) => sel.selected.has(i.path)) : [];
  const total = listing?.items.length ?? 0;
  const hiddenCount = total - items.length;

  let content: React.ReactNode;
  if (searching) {
    const props = { pane, tab, dir: path, items, active: isActive };
    if (search?.error) content = <div className="empty-state"><div className="empty-title">Search failed</div><div className="muted empty-msg">{search.error.message}</div></div>;
    else {
      if (tab.view === "icons") content = <IconView {...props} />;
      else if (tab.view === "gallery") content = <GalleryView {...props} />;
      else content = <DetailsView {...props} compact={tab.view === "list"} searching />;
      if (search && !search.loading && items.length === 0)
        content = (
          <div className="empty-wrap">
            {content}
            <div className="empty-overlay muted">No results for “{q}”</div>
          </div>
        );
    }
  } else if (path === VIRTUAL.thisPC) content = <ThisPCView pane={pane} />;
  else if (path === VIRTUAL.recycle) content = <RecycleBinView pane={pane} />;
  else if (path === VIRTUAL.network) content = <NetworkView pane={pane} />;
  else if (listing?.error) content = <ErrorState message={listing.error.message} kind={listing.error.kind} path={path} pane={pane} />;
  else {
    const props = { pane, tab, dir: path, items, active: isActive };
    switch (tab.view) {
      case "icons":
        content = <IconView {...props} />;
        break;
      case "list":
        content = <DetailsView {...props} compact />;
        break;
      case "columns":
        content = <ColumnView {...props} version={listing?.version ?? 0} />;
        break;
      case "gallery":
        content = <GalleryView {...props} />;
        break;
      default:
        content = <DetailsView {...props} />;
    }
    if (!listing?.loading && items.length === 0 && tab.view !== "columns") {
      content = (
        <div className="empty-wrap">
          {content}
          <div className="empty-overlay muted">{tab.query ? `No items match “${tab.query}”` : total > 0 ? "All items are hidden" : "This folder is empty"}</div>
        </div>
      );
    }
  }

  const startPreviewResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = previewWidth;
    const move = (ev: MouseEvent) => setSettings({ previewWidth: Math.min(640, Math.max(220, w0 - (ev.clientX - x0))) });
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const dirItem: FileItem | undefined =
    !isVirtual(path) && path
      ? { name: basename(path), path, isDir: true, size: 0, modified: 0, created: 0, attrs: 0x10, link: 0, ext: "", hidden: false, system: false }
      : undefined;

  return (
    <section className={`pane${isActive ? " active" : ""}${dual ? " dual" : ""}`} onMouseDown={() => useWorkspace.getState().setActivePane(pane)}>
      <TabStrip pane={pane} />
      <Toolbar pane={pane} />
      {q && <SearchBar pane={pane} tab={tab} path={path} ready={evReady} scope={scope} result={search} status={evStatus} useEv={useEv} />}
      <div className="pane-body">
        <div className={`pane-content view-${tab.view}${slow || search?.loading ? " loading" : ""}`}>{content}</div>
        {showPreview && (!isVirtual(path) || searching) && (searching || (tab.view !== "columns" && tab.view !== "gallery")) && (
          <aside className="preview-pane" style={{ width: previewWidth }}>
            <div className="preview-resize" onMouseDown={startPreviewResize} />
            <InfoPanel items={selectedItems} dirItem={dirItem} />
          </aside>
        )}
      </div>
      {(!isVirtual(path) || searching) && (
        <StatusBar items={items} total={total} selected={selectedItems} path={path} loading={searching ? !!search?.loading : !!listing?.loading} hiddenCount={hiddenCount} search={searching ? search : undefined} />
      )}
    </section>
  );
}
