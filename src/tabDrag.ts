/**
 * Dragging tabs: along their strip to reorder them, into the other pane, out of the window (a new
 * window appears where the tab is dropped) and into the strip of another AUREL window.
 *
 * Built on pointer events: HTML drag and drop does not work in a WebView that also takes file drops,
 * and it could not tell which window is under the cursor. While the tab is out of its strip a small
 * native window carries its picture (`tab_ghost_show`), and `tab_drag_over` says what lies under it.
 */
import { emitTo, type EventCallback } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { flushSync } from "react-dom";
import { create } from "zustand";
import { api, type DragOver } from "./ipc/api";
import { t } from "./i18n";
import { reportError, useUi } from "./state/ui";
import { useSettings } from "./state/settings";
import { swallowClick } from "./sidebarDrag";
import { handOffTab, useWorkspace, ws, type PaneId, type Tab } from "./state/workspace";

export interface TabSlot {
  pane: PaneId;
  index: number;
}

/** Where a tab dragged over this window would land (a line marks it). */
export const useTabSlot = create<{ slot: TabSlot | null }>(() => ({ slot: null }));
const mark = (slot: TabSlot | null) => {
  const was = useTabSlot.getState().slot;
  if (was?.pane !== slot?.pane || was?.index !== slot?.index) useTabSlot.setState({ slot });
};

/** The pane has one tab and shows no row of tabs: the title in its toolbar is the tab. */
export function useSolo(pane: PaneId) {
  const one = useWorkspace((s) => s.panes[pane].tabs.length < 2);
  const always = useSettings((s) => s.tabBar === "always");
  const held = useTabSlot((s) => s.slot?.pane === pane);
  return one && !always && !held;
}

/** Dragging this far (px) above or below the strip takes the tab out of it. */
const TEAR = 26;
const START = 5;
const self = getCurrentWindow().label;
/** Only events sent to this window: the plain `listen` also hears those meant for others. */
const listen = <T>(name: string, cb: EventCallback<T>) => getCurrentWindow().listen<T>(name, cb);
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const tabsIn = (strip: Element) => [...strip.querySelectorAll<HTMLElement>(".tab:not(.closing)")];

/** The gap between tabs at a point of this window (CSS px), or null when no strip is there. A pane with one
 *  tab shows no strip: there the toolbar takes tabs too, except from the pane itself (`own`). */
function slotAt(x: number, y: number, own?: PaneId): TabSlot | null {
  for (const strip of document.querySelectorAll<HTMLElement>(".tabstrip")) {
    const r = strip.getBoundingClientRect();
    const single = tabsIn(strip).length < 2 && strip.dataset.strip !== own;
    const top = single ? (strip.parentElement?.getBoundingClientRect().top ?? r.top) : r.top - TEAR;
    if (x < r.left || x > r.right || y < top || y > r.bottom + 6) continue;
    const at = tabsIn(strip).findIndex((el) => {
      const b = el.getBoundingClientRect();
      return x < b.left + b.width / 2;
    });
    return { pane: strip.dataset.strip as PaneId, index: at < 0 ? tabsIn(strip).length : at };
  }
  return null;
}

/** The dragged tab as a small window: its title, and lines for files. */
function picture(title: string) {
  const dpr = window.devicePixelRatio;
  const [w, h, pad] = [236, 156, 16];
  const c = document.createElement("canvas");
  c.width = Math.round((w + pad * 2) * dpr);
  c.height = Math.round((h + pad * 2) * dpr);
  const g = c.getContext("2d", { willReadFrequently: true })!;
  const css = getComputedStyle(document.documentElement);
  const color = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  const dark = document.documentElement.dataset.theme === "dark";
  const ink = (a: number) => (dark ? `rgba(255,255,255,${a})` : `rgba(20,28,44,${a})`);
  g.scale(dpr, dpr);
  g.translate(pad, pad);
  const box = (x: number, y: number, bw: number, bh: number, r: number, fill: string) => {
    g.beginPath();
    g.roundRect(x, y, bw, bh, r);
    g.fillStyle = fill;
    g.fill();
  };
  g.shadowColor = "rgba(0,0,0,0.32)";
  g.shadowBlur = 14 * dpr;
  g.shadowOffsetY = 4 * dpr;
  box(0, 0, w, h, 14, `rgb(${color("--window-rgb", dark ? "30,30,32" : "236,237,240")})`);
  g.shadowColor = "transparent";
  g.strokeStyle = ink(0.14);
  g.lineWidth = 1;
  g.stroke();
  box(8, 8, 150, 26, 13, color("--surface", dark ? "#2a2a2c" : "#ffffff"));
  box(18, 16, 12, 9, 2.5, `rgb(${color("--accent-rgb", "10,132,255")})`);
  g.fillStyle = color("--text", dark ? "#fff" : "#1d1d1f");
  g.font = `500 12px ${getComputedStyle(document.body).fontFamily || "Segoe UI, sans-serif"}`;
  g.textBaseline = "middle";
  let text = title;
  while (text.length > 1 && g.measureText(text === title ? text : text + "…").width > 112) text = text.slice(0, -1);
  g.fillText(text === title ? text : text + "…", 36, 21.5);
  box(8, 42, w - 16, h - 50, 9, `rgb(${color("--content-rgb", dark ? "24,24,26" : "255,255,255")})`);
  for (let i = 0; i < 5; i++) {
    box(20, 54 + i * 18, 10, 8, 2, ink(0.2));
    box(38, 55.5 + i * 18, [92, 64, 110, 76, 88][i], 5, 2.5, ink(0.13));
  }
  const data = g.getImageData(0, 0, c.width, c.height).data;
  // it hangs a little under the cursor, so the mark in a strip stays visible
  return { data: new Uint8Array(data.buffer), w: c.width, h: c.height, x: Math.round((pad + 24) * dpr), y: 0 };
}

let dragging = false;

/** Starts on a press on a tab, or on the title in the toolbar when that stands for the only tab (it has no
 *  strip to move along: it comes out at once). Nothing moves until the pointer has travelled a few pixels. */
export function beginTabDrag(e: React.PointerEvent<HTMLElement>, pane: PaneId, tab: Tab, title: string) {
  if (e.button !== 0 || dragging || (e.target as Element).closest(".tab-close")) return;
  const el = e.currentTarget;
  const strip = el.closest<HTMLElement>(".tabstrip");
  const id = e.pointerId;
  const start = { x: e.clientX, y: e.clientY };
  const own = el.getBoundingClientRect();
  const grab = { x: start.x - own.left, y: start.y - own.top };

  let phase: "press" | "strip" | "out" | "done" = "press";
  let tabs: HTMLElement[] = [];
  let rects: DOMRect[] = [];
  let from = 0;
  let to = 0;
  let over: DragOver | null = null;
  let told: string | null = null; // the other window that shows a mark
  let asking = false;

  const clear = () => {
    for (const other of tabs) {
      other.style.transform = "";
      other.style.transition = "";
    }
    el.classList.remove("dragged", "torn");
  };
  const tell = (label: string | null, at?: DragOver) => {
    if (told && told !== label) void emitTo(told, "tab-leave");
    told = label;
    if (label && at) void emitTo(label, "tab-over", { x: at.x, y: at.y });
  };

  const enterStrip = () => {
    if (!strip) return;
    phase = "strip";
    clear();
    tabs = tabsIn(strip);
    from = to = tabs.indexOf(el);
    rects = tabs.map((n) => n.getBoundingClientRect());
    for (const n of tabs) n.style.transition = n === el || reduced() ? "none" : "transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)";
    el.classList.add("dragged");
    mark(null);
    tell(null);
  };
  const slide = (x: number) => {
    const min = rects[0].left;
    const max = rects[rects.length - 1].right - rects[from].width;
    const left = Math.min(max, Math.max(min, x - grab.x));
    el.style.transform = `translateX(${left - rects[from].left}px)`;
    const mid = left + rects[from].width / 2;
    to = rects.filter((r, i) => i !== from && r.left + r.width / 2 < mid).length;
    const step = rects[from].width + (rects.length > 1 ? rects[1].left - rects[0].right : 0);
    tabs.forEach((n, i) => {
      if (i === from) return;
      const shift = i > from && i <= to ? -step : i < from && i >= to ? step : 0;
      n.style.transform = shift ? `translateX(${shift}px)` : "";
    });
  };
  const leaveStrip = () => {
    phase = "out";
    clear();
    el.classList.add("torn");
    const p = picture(title);
    void api.tabGhostShow(p.data, p).then(() => {
      if (phase !== "out") void api.tabGhostHide();
    });
  };
  /** Asks what is under the cursor and marks the place there. One question at a time. */
  const look = async () => {
    if (asking || phase !== "out") return;
    asking = true;
    const at = await api.tabDragOver().catch(() => null);
    asking = false;
    if (phase !== "out") return;
    over = at;
    const here = at?.label === self ? slotAt(at.x, at.y, pane) : null;
    if (here && here.pane === pane && strip) {
      void api.tabGhostHide();
      enterStrip();
      slide(at!.x);
      return;
    }
    mark(here?.pane === pane ? null : here);
    tell(at && at.label !== self ? at.label : null, at ?? undefined);
  };

  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    if (phase === "press") {
      if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < START) return;
      dragging = true;
      el.setPointerCapture(id);
      if (strip) enterStrip();
      else leaveStrip();
    }
    if (phase === "strip" && strip) {
      const r = strip.getBoundingClientRect();
      const out = ev.clientY < r.top - TEAR || ev.clientY > r.bottom + TEAR || ev.clientX < r.left - TEAR || ev.clientX > r.right + TEAR;
      if (out) leaveStrip();
      else slide(ev.clientX);
    }
    void look();
  };

  const settle = () => {
    // the tab glides from where it was let go into its place
    const before = el.getBoundingClientRect().left;
    if (to !== from) flushSync(() => ws().moveTab(pane, tab.id, to > from ? to + 1 : to));
    clear();
    const d = before - el.getBoundingClientRect().left;
    if (d && !reduced()) el.animate([{ transform: `translateX(${d}px)` }, { transform: "none" }], { duration: 170, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
  };

  const drop = async () => {
    const at = await api.tabDragOver().catch(() => over);
    void api.tabGhostHide();
    clear();
    mark(null);
    const live = [...ws().panes[pane].tabs].find((x) => x.id === tab.id);
    if (!live) return tell(null);
    if (at && at.label !== self) {
      told = null; // the drop clears its mark itself
      if (await give(at, live)) return void leave(pane, live.id);
    } else {
      const here = at ? slotAt(at.x, at.y, pane) : null;
      if (here && here.pane !== pane) return ws().moveTabToPane(pane, live.id, here.pane, here.index);
      if (here) return;
      // let go over the toolbar it came from: nothing was meant
      if (at && !strip && el.closest(".toolbar")!.getBoundingClientRect().bottom > at.y) return;
    }
    // the new window hangs on the cursor by its title
    const title = document.querySelector("[data-pane='left'] .tb-title")?.getBoundingClientRect();
    const hold = { x: (title?.left ?? 320) + 40, y: 26 };
    const maximized = await getCurrentWindow().isMaximized();
    const key = handOffTab(live);
    await api.newWindow(undefined, key, maximized ? hold : { ...hold, width: window.innerWidth, height: window.innerHeight });
    // the only tab of a window opens there as well: this window keeps its folder
    const only = ws().panes[pane].tabs.length === 1 && !ws().dual;
    if (!only) ws().detachTab(pane, live.id);
  };

  const finish = (cancelled: boolean) => {
    const was = phase;
    if (was === "done") return;
    phase = "done";
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("blur", onCancel);
    if (was === "press") return;
    swallowClick();
    if (was === "strip" && !cancelled) settle();
    else if (was === "out" && !cancelled) void drop().catch((err) => reportError(err, t("Move tab"))).finally(() => (dragging = false));
    else {
      clear();
      mark(null);
      tell(null);
      void api.tabGhostHide();
    }
    if (was !== "out" || cancelled) dragging = false;
  };
  const onUp = (ev: PointerEvent) => ev.pointerId === id && finish(false);
  const onCancel = () => finish(true);
  const onKey = (ev: KeyboardEvent) => {
    if (phase === "press") return;
    ev.preventDefault();
    ev.stopPropagation();
    if (ev.key === "Escape") finish(true);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("blur", onCancel);
}

/** Closes the window when its last tab went to another one. */
function leave(pane: PaneId, id: string) {
  if (ws().detachTab(pane, id)) void getCurrentWindow().close();
}

/** Offers the tab to another window; true once that window says it has it. The tab stays here otherwise. */
async function give(at: DragOver, tab: Tab) {
  const token = crypto.randomUUID();
  let settled = (_: boolean) => {};
  const answer = new Promise<boolean>((resolve) => (settled = resolve));
  const off = await listen<{ token: string; taken: boolean }>("tab-answer", (e) => e.payload.token === token && settled(e.payload.taken));
  const timer = window.setTimeout(() => settled(false), 2000);
  await emitTo(at.label, "tab-drop", { x: at.x, y: at.y, tab, from: self, token });
  const taken = await answer;
  clearTimeout(timer);
  off();
  return taken;
}

/** Opens a tab in a window of its own (the tab's menu). */
export async function tabToNewWindow(pane: PaneId, tab: Tab) {
  await api.newWindow(undefined, handOffTab(tab));
  ws().detachTab(pane, tab.id);
}

/** Takes tabs dragged here from other windows. */
export function listenTabDrops() {
  const blocked = () => {
    const u = useUi.getState();
    return u.settingsOpen || !!u.batchRename || !!u.duplicates || u.paletteOpen;
  };
  const offs = [
    listen<{ x: number; y: number }>("tab-over", (e) => mark(blocked() ? null : slotAt(e.payload.x, e.payload.y))),
    listen("tab-leave", () => mark(null)),
    listen<{ x: number; y: number; tab: Tab; from: string; token: string }>("tab-drop", (e) => {
      const { x, y, tab, from, token } = e.payload;
      mark(null);
      const slot = blocked() ? null : slotAt(x, y);
      if (slot) {
        ws().insertTab(slot.pane, tab, slot.index);
        void getCurrentWindow().setFocus();
      }
      void emitTo(from, "tab-answer", { token, taken: !!slot });
    }),
  ];
  return () => offs.forEach((off) => void off.then((f) => f()));
}
