import { useEffect, useMemo } from "react";
import { create } from "zustand";
import { settings, useSettings } from "../../state/settings";
import type { GlassOptics } from "../liquid-glass/glass-layer";

type Kit = typeof import("./kit");

const useKitStore = create<{ kit: Kit | null }>(() => ({ kit: null }));
let loading: Promise<void> | null = null;

/** Fetches the glass kit once. Called at startup when the look is on, so the first frame has it. */
export function loadGlassKit() {
  loading ??= import("./kit").then(
    (kit) => useKitStore.setState({ kit }),
    (e) => {
      loading = null; // the plain CSS look stays; the next use tries again
      console.warn("Liquid Glass is unavailable", e);
    },
  );
  return loading;
}

export const isLiquid = () => settings().glass && settings().material === "liquid";
export const useIsLiquid = () => useSettings((s) => s.glass && s.material === "liquid");

/** Height at the bottom of a file list that the floating status pill covers. */
export const useBottomSpace = () => (useIsLiquid() ? 52 : 0);

/** The kit while the Liquid Glass look is on and loaded, else null. */
export function useGlassKit(): Kit | null {
  const on = useIsLiquid();
  const kit = useKitStore((s) => s.kit);
  useEffect(() => {
    if (on && !kit) void loadGlassKit();
  }, [on, kit]);
  return on ? kit : null;
}

/**
 * `control`: buttons and button groups, swell and stretch under the pointer.
 * `field`: the address bar and the search field, the same glass held still.
 * `pill`: small glass that floats over the files (status, toasts): frosted a little so it reads.
 * `panel`: menus and popovers. `dialog`: larger panes with text on them.
 */
export type GlassLook = "control" | "field" | "pill" | "panel" | "dialog";

/** Clear, thin-edged glass: what is behind stays sharp in the middle, bends through a rounded bezel at
 *  the edge with a trace of colour split, under a faint hairline rim: the edge is felt more than seen. */
const EDGE: GlassOptics = {
  bendMode: "bezel",
  refraction: 1.7,
  dispersion: 0.6,
  rimShine: 0.28,
  rim: 0.4,
  rimWidth: 0.7,
  inner: 0,
  fresnel: 0.3,
  reflection: 0.15,
  caustic: 0.35,
  mirror: 0.5,
  shadow: 0.55,
  clearBlur: 0,
  clearBlurEdge: 0.6,
  saturation: 1.2,
  cursorLight: false,
};
/** `rest`: shade it as if it were this tall (px), so the rim of a tall pane stays a hairline. */
const LOOKS: Record<GlassLook, { swell: boolean; blur: number; frost: number; min: number; rest?: number; optics: GlassOptics }> = {
  control: { swell: true, blur: 0, frost: 0.5, min: 0.04, optics: { ...EDGE, cursorLight: true } },
  field: { swell: false, blur: 0, frost: 0.55, min: 0.06, optics: EDGE },
  pill: { swell: false, blur: 5, frost: 0.8, min: 0.42, optics: { ...EDGE, frostEdge: 0.35 } },
  panel: { swell: false, blur: 12, frost: 0.88, min: 0.58, rest: 64, optics: { ...EDGE, frostEdge: 0.3, shadow: 1.6, shadowSoftness: 1.4 } },
  dialog: { swell: false, blur: 18, frost: 0.92, min: 0.7, rest: 80, optics: { ...EDGE, frostEdge: 0.3, shadow: 1.8, shadowSoftness: 1.6 } },
};

/** Counts changes behind the glass (another folder, a selection). The engine follows scrolling and theme
 *  changes itself, but nobody tells it that the page under a resting glass is a different one. */
const useBehind = create<{ n: number }>(() => ({ n: 0 }));
let soon: number | undefined;
let later: number | undefined;
const look = () => useBehind.setState((s) => ({ n: s.n + 1 }));

/** Something behind the glass changed: takes its picture again, once now and once when icons and fades are in. */
export function glassBehindChanged() {
  clearTimeout(soon);
  clearTimeout(later);
  soon = window.setTimeout(look, 90);
  later = window.setTimeout(look, 600);
}

/** Counts changes of theme, scheme and background, once the document shows them. A lens reads the colours
 *  around it only when it is made, so it is made again (used as its key). */
export const useLook = create<{ n: number }>(() => ({ n: 0 }));
export function lookChanged() {
  useLook.setState((s) => ({ n: s.n + 1 }));
  glassBehindChanged();
}

/**
 * Turns its parent into liquid glass while that look is on; nothing otherwise. Must be the parent's
 * first child, and the parent carries `data-glass-host`.
 */
export function Glass({ look }: { look: GlassLook }) {
  const kit = useGlassKit();
  const clarity = useSettings((s) => s.liquidClarity);
  const dark = useSettings((s) => s.theme); // re-tint when the theme is switched
  const l = LOOKS[look];
  const tint = l.frost + (l.min - l.frost) * (clarity / 100);
  const behind = useBehind((s) => s.n);
  // new optics make the layer repaint
  const optics = useMemo(() => ({ ...l.optics }), [l, dark, behind]);
  if (!kit) return null;
  return <kit.GlassLayer material="clear" tint={tint} blur={l.blur} swell={l.swell} restHeight={l.rest} optics={optics} />;
}
