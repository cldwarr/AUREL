/**
 * Dragging in the sidebar: a pinned folder to another place or section, a whole section past the others.
 *
 * Built on pointer events: HTML drag and drop does not work in a WebView that also takes file drops.
 * Files and folders dragged here from a view or another program arrive in nativeDrag.ts, which asks
 * `linkSlotAt` for the gap under the cursor.
 */
import { create } from "zustand";
import { settings, useSettings, type SidebarLink } from "./state/settings";

/** A gap in a list of pinned folders: before the link `before`, or at the end. */
export interface LinkSlot {
  list: string;
  before: string | null;
}

/** The gap a dragged folder would go to (a line marks it). */
export const useLinkSlot = create<{ slot: LinkSlot | null }>(() => ({ slot: null }));
export function markLink(slot: LinkSlot | null) {
  const was = useLinkSlot.getState().slot;
  if (was?.list !== slot?.list || was?.before !== slot?.before) useLinkSlot.setState({ slot });
}

const START = 5;
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
const SLIDE = "transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)";

/* ---------------- the order of the sections ---------------- */

/** Every section once, in the user's order; one the order does not know yet goes above Locations. */
export function sectionOrder(order: string[], custom: { id: string }[]): string[] {
  const all = ["favorites", ...custom.map((s) => s.id), "locations", "tags"];
  const out = order.filter((id, i) => all.includes(id) && order.indexOf(id) === i);
  for (const id of all) {
    if (out.includes(id)) continue;
    const at = id === "favorites" ? 0 : id === "tags" ? out.length : out.indexOf("locations");
    out.splice(at < 0 ? out.length : at, 0, id);
  }
  return out;
}

export function moveSection(id: string, to: number) {
  const s = settings();
  const order = sectionOrder(s.sidebarOrder, s.sections).filter((x) => x !== id);
  order.splice(to, 0, id);
  s.set({ sidebarOrder: order });
}

/* ---------------- pinned folders ---------------- */

const linksIn = (list: string): SidebarLink[] => (list === "favorites" ? settings().favorites : (settings().sections.find((s) => s.id === list)?.items ?? []));

/** Puts links into a list at a gap; a link that is already somewhere moves there. */
export function placeLinks(links: SidebarLink[], slot: LinkSlot) {
  const ids = new Set(links.map((l) => l.id));
  if (slot.before && ids.has(slot.before)) {
    // dropped before itself: the gap is before the next one that stays
    const all = linksIn(slot.list);
    slot = { ...slot, before: all.slice(all.findIndex((l) => l.id === slot.before)).find((l) => !ids.has(l.id))?.id ?? null };
  }
  const put = (list: string, all: SidebarLink[]) => {
    const rest = all.filter((l) => !ids.has(l.id));
    if (list !== slot.list) return rest;
    const at = slot.before ? rest.findIndex((l) => l.id === slot.before) : -1;
    rest.splice(at < 0 ? rest.length : at, 0, ...links);
    return rest;
  };
  const s = settings();
  s.set({ favorites: put("favorites", s.favorites), sections: s.sections.map((sec) => ({ ...sec, items: put(sec.id, sec.items) })) });
}

/** The gap under a point of the window. `edges`: only near the edge of a row, its middle means the folder itself. */
export function linkSlotAt(x: number, y: number, edges = false): LinkSlot | null {
  for (const box of document.querySelectorAll<HTMLElement>("[data-links]")) {
    const r = box.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom + 6) continue;
    const scroll = box.closest(".sb-scroll")?.getBoundingClientRect();
    if (scroll && (y < scroll.top || y > scroll.bottom)) continue;
    const list = box.dataset.links!;
    if (box.querySelector(".sb-items.collapsed")) return { list, before: null };
    const rows = [...box.querySelectorAll<HTMLElement>("[data-link]")];
    for (let i = 0; i < rows.length; i++) {
      const b = rows[i].getBoundingClientRect();
      if (y >= b.bottom) continue;
      const next = rows[i + 1]?.dataset.link ?? null;
      const part = (y - b.top) / b.height;
      if (edges && rows[i].dataset.dropPath && part > 0.28 && part < 0.72) return null;
      return { list, before: part < 0.5 ? rows[i].dataset.link! : next };
    }
    return { list, before: null };
  }
  return null;
}

/* ---------------- the gestures ---------------- */

/** A press that became a drag is not a click. */
export function swallowClick() {
  const stop = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };
  window.addEventListener("click", stop, { capture: true, once: true });
  window.setTimeout(() => window.removeEventListener("click", stop, true), 60);
}

let dragging = false;

/** Follows the pointer from a press on; `move` gets the pointer and how far the content has scrolled since. */
function follow(e: React.PointerEvent<HTMLElement>, on: { start: () => void; move: (x: number, y: number, scrolled: number) => void; end: (cancelled: boolean) => void }) {
  if (e.button !== 0 || dragging) return;
  const el = e.currentTarget;
  const box = el.closest<HTMLElement>(".sb-scroll")!;
  const id = e.pointerId;
  const from = { x: e.clientX, y: e.clientY, top: box.scrollTop };
  let at = { x: from.x, y: from.y };
  let started = false;
  let raf = 0;
  // near the top or the bottom the list scrolls on
  const tick = () => {
    const r = box.getBoundingClientRect();
    const d = at.y < r.top + 24 ? at.y - r.top - 24 : at.y > r.bottom - 24 ? at.y - r.bottom + 24 : 0;
    if (d) {
      const was = box.scrollTop;
      box.scrollTop += Math.max(-9, Math.min(9, d / 3));
      if (box.scrollTop !== was) on.move(at.x, at.y, box.scrollTop - from.top);
    }
    raf = requestAnimationFrame(tick);
  };
  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    at = { x: ev.clientX, y: ev.clientY };
    if (!started) {
      if (Math.hypot(at.x - from.x, at.y - from.y) < START) return;
      started = dragging = true;
      el.setPointerCapture(id);
      on.start();
      raf = requestAnimationFrame(tick);
    }
    on.move(at.x, at.y, box.scrollTop - from.top);
  };
  const finish = (cancelled: boolean) => {
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("blur", onCancel);
    window.removeEventListener("keydown", onKey, true);
    cancelAnimationFrame(raf);
    if (!started) return;
    dragging = false;
    swallowClick();
    on.end(cancelled);
  };
  const onUp = (ev: PointerEvent) => ev.pointerId === id && finish(false);
  const onCancel = () => finish(true);
  const onKey = (ev: KeyboardEvent) => {
    if (!started || ev.key !== "Escape") return;
    ev.preventDefault();
    ev.stopPropagation();
    finish(true);
  };
  window.addEventListener("pointermove", onMove);
  window.addEventListener("pointerup", onUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("blur", onCancel);
  window.addEventListener("keydown", onKey, true);
}

/** A press on a pinned folder: dragged, it goes to the gap the line marks. */
export function beginLinkDrag(e: React.PointerEvent<HTMLElement>, link: SidebarLink) {
  const el = e.currentTarget;
  const y0 = e.clientY;
  follow(e, {
    start: () => el.classList.add("lifted"),
    move: (x, y, scrolled) => {
      el.style.transform = `translateY(${y - y0 + scrolled}px)`;
      markLink(linkSlotAt(x, y));
    },
    end: (cancelled) => {
      const slot = useLinkSlot.getState().slot;
      el.classList.remove("lifted");
      el.style.transform = "";
      markLink(null);
      if (!cancelled && slot) placeLinks([link], slot);
    },
  });
}

/** A press on the title of a section: dragged, the others make room for it. */
export function beginSectionDrag(e: React.PointerEvent<HTMLElement>, id: string) {
  if ((e.target as Element).closest("button")) return;
  const el = e.currentTarget.closest<HTMLElement>("[data-section]")!;
  const y0 = e.clientY;
  let all: HTMLElement[] = [];
  let boxes: { top: number; height: number }[] = [];
  let from = 0;
  let to = 0;
  follow(e, {
    start: () => {
      all = [...el.parentElement!.querySelectorAll<HTMLElement>("[data-section]")];
      boxes = all.map((n) => ({ top: n.offsetTop, height: n.offsetHeight }));
      from = to = all.indexOf(el);
      for (const n of all) n.style.transition = n === el || reduced() ? "none" : SLIDE;
      el.classList.add("lifted");
    },
    move: (_x, y, scrolled) => {
      const own = boxes[from];
      const last = boxes[boxes.length - 1];
      const top = Math.max(boxes[0].top - 8, Math.min(last.top + last.height - own.height + 8, own.top + y - y0 + scrolled));
      el.style.transform = `translateY(${top - own.top}px)`;
      const mid = (b: { top: number; height: number }) => b.top + b.height / 2;
      to = boxes.filter((b, i) => (i < from ? mid(b) < top : i > from && mid(b) < top + own.height)).length;
      // the height it leaves, with the space between two sections
      const step = from + 1 < boxes.length ? boxes[from + 1].top - own.top : own.top - boxes[from - 1].top - boxes[from - 1].height + own.height;
      all.forEach((n, i) => {
        if (i === from) return;
        const shift = i > from && i <= to ? -step : i < from && i >= to ? step : 0;
        n.style.transform = shift ? `translateY(${shift}px)` : "";
      });
    },
    end: (cancelled) => {
      const before = el.getBoundingClientRect().top;
      for (const n of all) {
        n.style.transition = "";
        n.style.transform = "";
      }
      el.classList.remove("lifted");
      if (!cancelled && to !== from) moveSection(id, to);
      // it glides from where it was let go into its place
      requestAnimationFrame(() => {
        const d = before - el.getBoundingClientRect().top;
        if (d && !reduced()) el.animate([{ transform: `translateY(${d}px)` }, { transform: "none" }], { duration: 170, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
      });
    },
  });
}

/** Adds an empty section under Favorites; returns its id. */
export function addSection(title: string): string {
  const s = useSettings.getState();
  const id = `sec:${Date.now()}`;
  const order = sectionOrder(s.sidebarOrder, s.sections);
  order.splice(order.indexOf("favorites") + 1, 0, id);
  s.set({ sections: [...s.sections, { id, title, items: [] }], sidebarOrder: order });
  return id;
}
