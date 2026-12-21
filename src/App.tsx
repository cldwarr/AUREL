import { listen } from "@tauri-apps/api/event";
import { startUpdateChecks } from "./updater";
import { useFileDrop } from "./nativeDrag";
import { listenTabDrops } from "./tabDrag";
import { installWheelZoom } from "./zoom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Columns2, Command, PanelLeft, Settings2 } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { api } from "./ipc/api";
import { reportError } from "./state/ui";
import { parent } from "./lib/path";
import { ContextMenu } from "./components/ContextMenu";
import { Glass, lookChanged } from "./components/liquid/Glass";
import { LiquidScene } from "./components/liquid/Scene";
import { IconDefs } from "./components/FileIcon";
import { ConfirmDialog, PromptDialog, Toasts, TransferQuestions } from "./components/Dialogs";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Pane } from "./components/Pane";
import { QuickLook } from "./components/QuickLook";
import { Sidebar } from "./components/Sidebar";
import { TransfersIndicator } from "./components/Transfers";
import { WindowControls } from "./components/WindowControls";
import { folderChanged, useListing } from "./state/listing";
import { configureIndex, useSearch } from "./state/search";
import { useSettings } from "./state/settings";
import { useSystem } from "./state/system";
import { listenTransfers } from "./state/transfers";
import { useUi } from "./state/ui";
import { useWorkspace, ws } from "./state/workspace";

import { t } from "./i18n";
// panels most sessions never open: loaded on first use, fetched ahead once the window is idle
const panels = {
  settings: () => import("./components/SettingsDialog"),
  rename: () => import("./components/BatchRenameDialog"),
  duplicates: () => import("./components/DuplicatesDialog"),
  palette: () => import("./components/CommandPalette"),
};
const SettingsDialog = lazy(() => panels.settings().then((m) => ({ default: m.SettingsDialog })));
const BatchRenameDialog = lazy(() => panels.rename().then((m) => ({ default: m.BatchRenameDialog })));
const DuplicatesDialog = lazy(() => panels.duplicates().then((m) => ({ default: m.DuplicatesDialog })));
const CommandPalette = lazy(() => panels.palette().then((m) => ({ default: m.CommandPalette })));

function Panels() {
  const settings = useUi((s) => s.settingsOpen);
  const rename = useUi((s) => !!s.batchRename);
  const duplicates = useUi((s) => !!s.duplicates);
  const palette = useUi((s) => s.paletteOpen);
  useEffect(() => {
    const id = window.setTimeout(() => requestIdleCallback(() => Object.values(panels).forEach((load) => void load().catch(() => undefined))), 3000);
    return () => clearTimeout(id);
  }, []);
  return (
    <Suspense fallback={null}>
      {rename && <BatchRenameDialog />}
      {duplicates && <DuplicatesDialog />}
      {settings && <SettingsDialog />}
      {palette && <CommandPalette />}
    </Suspense>
  );
}

function hexToRgb(hex: string) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return m ? `${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}` : "10, 132, 255";
}

/** Applies theme, accent and glass settings to the document and the native window. */
function useAppearance() {
  const theme = useSettings((s) => s.theme);
  const accent = useSettings((s) => s.accent);
  const glass = useSettings((s) => s.glass);
  const material = useSettings((s) => s.material);
  const palette = useSettings((s) => s.palette);
  const folderColor = useSettings((s) => s.folderColor);
  const appearance = useSystem((s) => s.appearance);
  const [systemDark, setSystemDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const on = () => setSystemDark(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  const dark = theme === "dark" || (theme === "system" && systemDark);
  // paths from the command line, and from later launches (single instance)
  useEffect(() => {
    const open = (paths: string[]) => {
      for (const p of paths) {
        const ws = useWorkspace.getState();
        api
          .stat(p)
          .then((e) => {
            const dir = e.d ? p : parent(p);
            if (dir) ws.newTab(ws.activePane, dir);
          })
          .catch((err) => reportError(err));
      }
    };
    void api.startupPaths().then(open).catch(() => undefined);
    // on the window itself: the plain `listen` also hears events meant for other windows
    const off = getCurrentWindow().listen<string[]>("open-paths", (e) => open(e.payload));
    return () => void off.then((f) => f());
  }, []);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = dark ? "dark" : "light";
    const liquid = glass && material === "liquid";
    root.dataset.liquid = String(liquid);
    // Liquid Glass paints its own backdrop: the window stays opaque and the Mica rules stay off
    root.dataset.glass = String(glass && !liquid && (appearance?.transparency ?? true));
    const color = accent === "system" ? (appearance?.accent ?? "#0a84ff") : accent;
    root.style.setProperty("--accent-rgb", hexToRgb(color));
    lookChanged();
    void getCurrentWindow().setTheme(theme === "system" ? null : theme);
    // native (shell) context menus follow the app theme
    void api.setMenuTheme(dark ? "dark" : "light").catch(() => undefined);
  }, [dark, glass, material, accent, appearance, theme]);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.palette = palette;
    if (folderColor === "accent") root.style.removeProperty("--folder-base");
    else root.style.setProperty("--folder-base", folderColor);
    lookChanged();
  }, [palette, folderColor]);
  useEffect(() => {
    document.documentElement.dataset.material = material;
    void api.setBackdrop(glass && material !== "liquid" ? material : "none");
  }, [glass, material]);
  useEffect(() => {
    const w = getCurrentWindow();
    const un = w.onFocusChanged(({ payload }) => (document.documentElement.dataset.active = String(payload)));
    return () => void un.then((f) => f());
  }, []);
}


export default function App() {
  useAppearance();
  const dual = useWorkspace((s) => s.dual);
  const split = useWorkspace((s) => s.splitRatio);
  const sidebarVisible = useSettings((s) => s.sidebarVisible);
  const sidebarWidth = useSettings((s) => s.sidebarWidth);
  const setSettings = useSettings((s) => s.set);
  const panesRef = useRef<HTMLDivElement>(null);
  const dropHint = useFileDrop();
  useEffect(() => installWheelZoom(), []);
  useEffect(() => listenTabDrops(), []);
  // only the first window looks for updates
  useEffect(() => (getCurrentWindow().label === "main" ? startUpdateChecks() : undefined), []);

  useEffect(() => {
    void listenTransfers();
    const un = listen<{ path: string }>("fs-changed", (e) => folderChanged(e.payload.path));
    const onFocus = () => {
      void useSystem.getState().refreshDrives();
      void useSystem.getState().refreshBin();
      void useSearch.getState().refreshStatus();
    };
    // Everything can be started or closed at any time
    void useSearch.getState().refreshStatus();
    const poll = window.setInterval(() => void useSearch.getState().refreshStatus(), 30_000);
    window.addEventListener("focus", onFocus);
    return () => {
      void un.then((f) => f());
      window.clearInterval(poll);
      window.removeEventListener("focus", onFocus);
    };
  }, []);

  // AUREL's own index: configured from the settings, status polled while it scans
  const home = useSystem((s) => s.known.home);
  const useIndex = useSettings((s) => s.useIndex);
  const indexRoots = useSettings((s) => s.indexRoots);
  const indexExcluded = useSettings((s) => s.indexExcluded);
  useEffect(() => void configureIndex(home), [home, useIndex, indexRoots, indexExcluded]);
  const indexState = useSearch((s) => s.index?.state);
  useEffect(() => {
    const ms = indexState === "scanning" ? 1500 : 30_000;
    const id = window.setInterval(() => void useSearch.getState().refreshIndex(), ms);
    return () => window.clearInterval(id);
  }, [indexState]);

  // free listings of closed tabs
  const tabIds = useWorkspace((s) => [...s.panes.left.tabs, ...s.panes.right.tabs].map((t) => t.id).join(","));
  useEffect(() => {
    const alive = new Set(tabIds.split(","));
    for (const key of Object.keys(useListing.getState().byKey)) if (!alive.has(key)) useListing.getState().drop(key);
  }, [tabIds]);

  const startSidebarResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = sidebarWidth;
    const move = (ev: MouseEvent) => setSettings({ sidebarWidth: Math.min(360, Math.max(160, w0 + ev.clientX - x0)) });
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  const startSplitResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const box = panesRef.current!.getBoundingClientRect();
    const move = (ev: MouseEvent) => ws().setSplitRatio((ev.clientX - box.left) / box.width);
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  return (
    <div className="app">
      <LiquidScene />
      {dropHint && (
        <div className="drop-hint" style={{ left: dropHint.x + 16, top: dropHint.y + 20 }}>
          {dropHint.text}
        </div>
      )}
      {sidebarVisible && (
        <div className="sidebar-wrap" style={{ width: sidebarWidth }}>
          <Sidebar />
          <div className="sidebar-resize" onMouseDown={startSidebarResize} />
        </div>
      )}
      <main className="main">
        <div className="chrome-actions">
          <TransfersIndicator />
          <div className="glass-group" role="toolbar" aria-label={t("Window")} data-glass-host="">
          <Glass look="control" />
          <button className="chrome-btn" onClick={() => useUi.getState().set({ paletteOpen: true })} title={t("Quick open (Ctrl+K)")}>
            <Command size={14} />
          </button>
          <button className="chrome-btn" onClick={() => setSettings({ sidebarVisible: !sidebarVisible })} title={t("Toggle sidebar (Ctrl+Alt+S)")}>
            <PanelLeft size={15} />
          </button>
          <button className={`chrome-btn${dual ? " on" : ""}`} onClick={() => ws().toggleDual()} title={t("Dual pane (Ctrl+Shift+D)")}>
            <Columns2 size={15} />
          </button>
          <button className="chrome-btn" onClick={() => useUi.getState().set({ settingsOpen: true })} title={t("Settings (Ctrl+,)")}>
            <Settings2 size={15} />
          </button>
          </div>
          <WindowControls />
        </div>
        <div className="panes" ref={panesRef}>
          <div className="pane-slot" data-pane="left" style={{ flexBasis: dual ? `${split * 100}%` : "100%" }}>
            <ErrorBoundary label="pane">
              <Pane pane="left" />
            </ErrorBoundary>
          </div>
          {dual && (
            <>
              <div className="split-handle" onMouseDown={startSplitResize} onDoubleClick={() => ws().setSplitRatio(0.5)} />
              <div className="pane-slot" data-pane="right" style={{ flexBasis: `${(1 - split) * 100}%` }}>
                <ErrorBoundary label="pane">
                  <Pane pane="right" />
                </ErrorBoundary>
              </div>
            </>
          )}
        </div>
      </main>
      <IconDefs />
      <ContextMenu />
      <QuickLook />
      <ConfirmDialog />
      <PromptDialog />
      <TransferQuestions />
      <Panels />
      <Toasts />
    </div>
  );
}
