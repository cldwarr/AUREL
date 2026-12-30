import { Folder, Monitor, Plus, X } from "lucide-react";
import { memo, useLayoutEffect, useRef } from "react";
import { basename, isVirtual, virtualLabel } from "../lib/path";
import { labelForPath } from "../state/system";
import { reportError, useUi } from "../state/ui";
import { currentPath, useWorkspace, type PaneId, type Tab } from "../state/workspace";
import { beginTabDrag, tabToNewWindow, useSolo, useTabSlot } from "../tabDrag";

import { t as tr } from "../i18n";

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Closes a tab after a short collapse animation. Every way of closing a tab goes through here
 * (button, middle click, menu, Ctrl+W), so they all look the same.
 */
export function closeTabAnimated(pane: PaneId, id: string) {
  const el = document.querySelector<HTMLElement>(`.tab[data-tab-id="${id}"]`);
  const ws = useWorkspace.getState();
  // the last tab is replaced, not removed: nothing to collapse
  if (!el || reducedMotion() || ws.panes[pane].tabs.length < 2) return ws.closeTab(pane, id);
  if (el.classList.contains("closing")) return;
  // start the collapse from the real width, not from max-width
  el.style.setProperty("--tab-w", `${el.getBoundingClientRect().width}px`);
  el.classList.add("closing");
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    useWorkspace.getState().closeTab(pane, id);
  };
  el.addEventListener("animationend", finish, { once: true });
  window.setTimeout(finish, 260);
}

export function tabTitle(t: Tab) {
  const p = currentPath(t);
  if (!p) return tr("New Tab");
  if (isVirtual(p)) return virtualLabel(p);
  return labelForPath(p) ?? basename(p);
}

export const TITLE_MOVE = { duration: 300, easing: "cubic-bezier(0.25, 0.8, 0.25, 1)" };

/** The name glides from its place in the toolbar into its tab, shrinking to the tab's size. */
function titleToTab(strip: HTMLElement, id: string) {
  const name = strip.querySelector<HTMLElement>(`.tab[data-tab-id="${id}"] .tab-title > span`);
  const from = strip.parentElement?.querySelector(".tb-title")?.getBoundingClientRect();
  if (!name || !from || reducedMotion()) return;
  const to = name.getBoundingClientRect();
  const dx = from.left + 10 - to.left;
  const dy = from.top + from.height / 2 - (to.top + to.height / 2);
  const move = name.animate([{ transform: `translate(${dx}px, ${dy}px) scale(1.25)`, fontWeight: 700 }, { transform: "none" }], TITLE_MOVE);
  strip.classList.add("landing");
  const landed = () => strip.classList.remove("landing");
  move.finished.then(landed, landed);
}

/** The row of tabs under the toolbar. With one tab it is only there when the settings ask for it, or
 *  while a tab from elsewhere is held over the pane; its element stays, the drag code looks for it. */
export const TabStrip = memo(function TabStrip({ pane }: { pane: PaneId }) {
  const tabs = useWorkspace((s) => s.panes[pane].tabs);
  const active = useWorkspace((s) => s.panes[pane].active);
  const w = useWorkspace.getState;
  const openMenu = useUi((s) => s.openMenu);
  const solo = useSolo(pane);
  const strip = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!solo) strip.current?.querySelector(".tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active, solo, tabs.length]);
  const dropIndex = useTabSlot((s) => (s.slot?.pane === pane ? s.slot.index : null));
  // tabs present when the strip first rendered do not animate in (app start, pane switch)
  const seen = useRef<Set<string> | null>(null);
  if (!seen.current) seen.current = new Set(tabs.map((t) => t.id));
  const born = useRef(new Map<string, number>());
  // a new tab keeps its "entering" class for the length of the animation, even across re-renders
  const entering = (id: string) => {
    if (seen.current!.has(id)) return false;
    const now = performance.now();
    if (!born.current.has(id)) born.current.set(id, now);
    return now - born.current.get(id)! < 320;
  };

  // the title in the toolbar comes down and is the first tab; with one tab left it goes up again (Toolbar)
  const wasSolo = useRef(solo);
  const only = useRef(tabs[0].id);
  useLayoutEffect(() => {
    if (wasSolo.current && !solo) titleToTab(strip.current!, only.current);
    wasSolo.current = solo;
    if (tabs.length === 1) only.current = tabs[0].id;
  }, [solo, tabs]);

  const menu = (e: React.MouseEvent, t: Tab) => {
    e.preventDefault();
    openMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { id: "new", label: tr("New Tab"), shortcut: "Ctrl+T", run: () => w().newTab(pane, currentPath(t)) },
        { id: "dup", label: tr("Duplicate Tab"), run: () => w().duplicateTab(pane, t.id) },
        { id: "move", label: pane === "left" ? tr("Move to Right Pane") : tr("Move to Left Pane"), run: () => w().moveTabToPane(pane, t.id, pane === "left" ? "right" : "left") },
        { id: "window", label: tr("Move to New Window"), run: () => void tabToNewWindow(pane, t).catch((e) => reportError(e, tr("Move tab"))) },
        { id: "s", label: "", separator: true },
        { id: "close", label: tr("Close Tab"), shortcut: "Ctrl+W", run: () => closeTabAnimated(pane, t.id) },
        {
          id: "others",
          label: tr("Close Other Tabs"),
          disabled: tabs.length < 2,
          run: () => tabs.filter((x) => x.id !== t.id).forEach((x) => closeTabAnimated(pane, x.id)),
        },
        { id: "reopen", label: tr("Reopen Closed Tab"), shortcut: "Ctrl+Shift+T", disabled: w().closed.length === 0, run: () => w().reopenClosed() },
      ],
    });
  };

  return (
    <div
      className={`tabstrip${solo ? " solo" : ""}`}
      ref={strip}
      data-strip={pane}
      onDoubleClick={(e) => e.target === e.currentTarget && w().newTab(pane, currentPath(tabs.find((t) => t.id === active)!))}
    >
      {tabs.map((t, i) => (
        <div
          key={t.id}
          data-tab-id={t.id}
          data-drop-path={isVirtual(currentPath(t)) ? undefined : currentPath(t)}
          className={`tab${entering(t.id) ? " entering" : ""}${t.id === active ? " active" : ""}${dropIndex === i ? " drop-before" : ""}${dropIndex === i + 1 && i === tabs.length - 1 ? " drop-after" : ""}`}
          onMouseDown={(e) => e.button === 0 && w().activateTab(pane, t.id)}
          onAuxClick={(e) => e.button === 1 && closeTabAnimated(pane, t.id)}
          onContextMenu={(e) => menu(e, t)}
          onPointerDown={(e) => beginTabDrag(e, pane, t, tabTitle(t))}
          title={currentPath(t)}
        >
          {tabs.length > 1 && (
            <button className="tab-close" onMouseDown={(e) => e.stopPropagation()} onClick={() => closeTabAnimated(pane, t.id)} aria-label={tr("Close tab")}>
              <X size={11} strokeWidth={2.4} />
            </button>
          )}
          {isVirtual(currentPath(t)) ? <Monitor className="tab-glyph" size={14} /> : <Folder className="tab-glyph" size={14} />}
          <span className="tab-title truncate">
            <span>{tabTitle(t)}</span>
          </span>
        </div>
      ))}
      <button className="tab-new" onClick={() => w().newTab(pane, currentPath(tabs.find((t) => t.id === active)!))} title={tr("New tab (Ctrl+T)")}>
        <Plus size={15} strokeWidth={1.8} />
      </button>
    </div>
  );
});
