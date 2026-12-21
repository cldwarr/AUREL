import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Columns2, PanelLeft, Settings2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { dropOp, transfer } from "./actions";
import { ContextMenu } from "./components/ContextMenu";
import { ConfirmDialog, PromptDialog, Toasts, TransferQuestions } from "./components/Dialogs";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Pane } from "./components/Pane";
import { QuickLook } from "./components/QuickLook";
import { SettingsDialog } from "./components/SettingsDialog";
import { Sidebar } from "./components/Sidebar";
import { TransfersIndicator } from "./components/Transfers";
import { WindowControls } from "./components/WindowControls";
import { isVirtual } from "./lib/path";
import { refreshPath, useListing } from "./state/listing";
import { useSearch } from "./state/search";
import { useSettings } from "./state/settings";
import { useSystem } from "./state/system";
import { listenTransfers } from "./state/transfers";
import { useUi } from "./state/ui";
import { activeTabOf, currentPath, useWorkspace, ws, type PaneId } from "./state/workspace";

function hexToRgb(hex: string) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  return m ? `${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}` : "10, 132, 255";
}

/** Applies theme, accent and glass settings to the document and the native window. */
function useAppearance() {
  const theme = useSettings((s) => s.theme);
  const accent = useSettings((s) => s.accent);
  const glass = useSettings((s) => s.glass);
  const appearance = useSystem((s) => s.appearance);
  const [systemDark, setSystemDark] = useState(() => matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const on = () => setSystemDark(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  const dark = theme === "dark" || (theme === "system" && systemDark);
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = dark ? "dark" : "light";
    root.dataset.glass = String(glass && (appearance?.transparency ?? true));
    const color = accent === "system" ? (appearance?.accent ?? "#0a84ff") : accent;
    root.style.setProperty("--accent-rgb", hexToRgb(color));
    void getCurrentWindow().setTheme(theme === "system" ? null : theme);
  }, [dark, glass, accent, appearance, theme]);
  useEffect(() => {
    const w = getCurrentWindow();
    const un = w.onFocusChanged(({ payload }) => (document.documentElement.dataset.active = String(payload)));
    return () => void un.then((f) => f());
  }, []);
}

/** Files dropped from other applications (Explorer, desktop, browsers). */
function useExternalDrop() {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const un = getCurrentWebview().onDragDropEvent((event) => {
      const p = event.payload;
      if (p.type === "enter" || p.type === "over") setOver(true);
      else if (p.type === "leave") setOver(false);
      else if (p.type === "drop") {
        setOver(false);
        const dpr = window.devicePixelRatio;
        const x = p.position.x / dpr;
        const y = p.position.y / dpr;
        const el = document.elementFromPoint(x, y) as HTMLElement | null;
        const paneEl = el?.closest("[data-pane]") as HTMLElement | null;
        const pane: PaneId = paneEl?.dataset.pane === "right" ? "right" : ws().activePane;
        const folderPath = (el?.closest("[data-path]") as HTMLElement | null)?.dataset.path;
        const tab = activeTabOf(pane);
        const listing = useListing.getState().byKey[tab.id];
        const targetItem = folderPath ? listing?.items.find((i) => i.path === folderPath && i.isDir) : undefined;
        const dest = targetItem?.path ?? currentPath(tab);
        if (!dest || isVirtual(dest) || !p.paths.length) return;
        void transfer(dropOp(p.paths, dest, { ctrlKey: false, shiftKey: false }), p.paths, dest, pane);
      }
    });
    return () => void un.then((f) => f());
  }, []);
  return over;
}

export default function App() {
  useAppearance();
  const dual = useWorkspace((s) => s.dual);
  const split = useWorkspace((s) => s.splitRatio);
  const sidebarVisible = useSettings((s) => s.sidebarVisible);
  const sidebarWidth = useSettings((s) => s.sidebarWidth);
  const setSettings = useSettings((s) => s.set);
  const panesRef = useRef<HTMLDivElement>(null);
  const externalOver = useExternalDrop();

  useEffect(() => {
    void listenTransfers();
    const un = listen<{ path: string }>("fs-changed", (e) => refreshPath(e.payload.path));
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
    <div className={`app${externalOver ? " external-drag" : ""}`}>
      {sidebarVisible && (
        <div className="sidebar-wrap" style={{ width: sidebarWidth }}>
          <Sidebar />
          <div className="sidebar-resize" onMouseDown={startSidebarResize} />
        </div>
      )}
      <main className="main">
        <div className="chrome-actions">
          <TransfersIndicator />
          <button className="chrome-btn" onClick={() => setSettings({ sidebarVisible: !sidebarVisible })} title="Toggle sidebar (Ctrl+Alt+S)">
            <PanelLeft size={15} />
          </button>
          <button className={`chrome-btn${dual ? " on" : ""}`} onClick={() => ws().toggleDual()} title="Dual pane (Ctrl+Shift+D)">
            <Columns2 size={15} />
          </button>
          <button className="chrome-btn" onClick={() => useUi.getState().set({ settingsOpen: true })} title="Settings (Ctrl+,)">
            <Settings2 size={15} />
          </button>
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
      <ContextMenu />
      <QuickLook />
      <ConfirmDialog />
      <PromptDialog />
      <TransferQuestions />
      <SettingsDialog />
      <Toasts />
    </div>
  );
}
