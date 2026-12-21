import { useRef, useState } from "react";
import { useSelection } from "../state/selection";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Rubber-band selection. `hitTest` receives a rectangle in scroll-content coordinates and
 * returns the paths inside it. Ctrl/Shift extend the existing selection.
 */
export function useMarquee(scrollRef: React.RefObject<HTMLDivElement | null>, tabId: string, hitTest: (r: Rect) => string[], topOffset = 0) {
  const [rect, setRect] = useState<Rect | null>(null);
  const state = useRef<{ x0: number; y0: number; base: Set<string>; raf?: number; last?: Rect; hits?: string } | null>(null);

  const onMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.target !== e.currentTarget) return;
    const el = scrollRef.current;
    if (!el) return;
    const box = el.getBoundingClientRect();
    const x0 = e.clientX - box.left + el.scrollLeft;
    const y0 = e.clientY - box.top + el.scrollTop - topOffset;
    const base = e.ctrlKey || e.shiftKey ? new Set(useSelection.getState().get(tabId).selected) : new Set<string>();
    state.current = { x0, y0, base };
    let lastClient = { x: e.clientX, y: e.clientY };

    const update = () => {
      const s = state.current;
      if (!s || !el) return;
      const b = el.getBoundingClientRect();
      const x1 = lastClient.x - b.left + el.scrollLeft;
      const y1 = lastClient.y - b.top + el.scrollTop - topOffset;
      const r = { x: Math.min(s.x0, x1), y: Math.min(s.y0, y1), w: Math.abs(x1 - s.x0), h: Math.abs(y1 - s.y0) };
      if (r.w < 3 && r.h < 3) return;
      // the loop runs on every frame (auto-scroll): do nothing while the band has not changed
      const l = s.last;
      if (l && l.x === r.x && l.y === r.y && l.w === r.w && l.h === r.h) return;
      s.last = r;
      setRect(r);
      const hits = hitTest(r);
      // hits are contiguous runs of a fixed order: count and ends identify them for a given column span
      const key = hits.length < 5000 ? hits.join("|") : `${hits.length}|${hits[0]}|${hits[hits.length - 1]}|${r.x}|${r.w}`;
      if (s.hits === key) return;
      s.hits = key;
      const next = new Set(s.base);
      for (const p of hits) {
        if (s.base.has(p)) next.delete(p);
        else next.add(p);
      }
      useSelection.getState().set(tabId, { selected: next, anchor: hits[0] ?? null, focus: hits[hits.length - 1] ?? null });
    };

    // auto-scroll while dragging near the edges
    const tick = () => {
      const s = state.current;
      if (!s || !el) return;
      const b = el.getBoundingClientRect();
      const edge = 28;
      if (lastClient.y < b.top + edge) el.scrollTop -= 14;
      else if (lastClient.y > b.bottom - edge) el.scrollTop += 14;
      update();
      s.raf = requestAnimationFrame(tick);
    };

    const move = (ev: MouseEvent) => {
      lastClient = { x: ev.clientX, y: ev.clientY };
      if (!state.current?.raf) state.current!.raf = requestAnimationFrame(tick);
    };
    const up = () => {
      if (state.current?.raf) cancelAnimationFrame(state.current.raf);
      state.current = null;
      setRect(null);
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };

  return { rect, onMouseDown };
}
