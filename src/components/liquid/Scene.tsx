import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { api } from "../../ipc/api";
import { useSettings } from "../../state/settings";
import { useListing } from "../../state/listing";
import { useSelection } from "../../state/selection";
import { useWorkspace } from "../../state/workspace";
import { glassBehindChanged, lookChanged, useIsLiquid } from "./Glass";

/** Brightness (0–1) of a picture: of its top strip, where the toolbar lies, and of all of it. */
function brightness(img: HTMLImageElement): [number, number] | null {
  const n = 20;
  const c = document.createElement("canvas");
  c.width = c.height = n;
  const x = c.getContext("2d", { willReadFrequently: true });
  if (!x) return null;
  try {
    x.drawImage(img, 0, 0, n, n);
    const d = x.getImageData(0, 0, n, n).data;
    const mean = (rows: number) => {
      let sum = 0;
      for (let i = 0; i < rows * n * 4; i += 4) sum += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
      return sum / (rows * n * 255);
    };
    return [mean(3), mean(n)];
  } catch {
    return null;
  }
}

/** How much of the base colour a wallpaper needs over it, so text on the glass reads in either theme. */
function veils([top, all]: [number, number]) {
  const cover = (from: number, to: number, base: number) => Math.round(Math.min(0.86, Math.max(0.2, (to - from) / (base - from))) * 100) + "%";
  const low = Math.min(top, all);
  const high = Math.max(top, all);
  return {
    "--veil-light": low >= 0.78 ? "20%" : cover(low, 0.78, 0.88),
    "--veil-dark": high <= 0.24 ? "20%" : cover(high, 0.24, 0.1),
  } as React.CSSProperties;
}

/** The picture behind the glass. Clear glass needs something to bend, so this look paints its own backdrop. */
export function LiquidScene() {
  const on = useIsLiquid();
  const scene = useSettings((s) => s.liquidScene);
  const [wallpaper, setWallpaper] = useState<string | null>(null);
  const [veil, setVeil] = useState<React.CSSProperties>();
  useEffect(() => {
    document.documentElement.dataset.scene = scene;
    lookChanged();
  }, [scene]);
  useEffect(() => {
    if (!on || scene !== "desktop") return;
    let live = true;
    // the wallpaper can be changed while AUREL is open
    const read = () => void api.desktopWallpaper().then((p) => live && setWallpaper(p)).catch(() => undefined);
    read();
    window.addEventListener("focus", read);
    return () => {
      live = false;
      window.removeEventListener("focus", read);
    };
  }, [on, scene]);
  useEffect(() => {
    if (!on) return;
    glassBehindChanged();
    const off = [useListing, useSelection, useWorkspace].map((store) => store.subscribe(glassBehindChanged));
    return () => off.forEach((f) => f());
  }, [on, scene, wallpaper]);
  if (!on) return null;
  const photo = scene === "desktop" && wallpaper;
  return (
    <div className="lg-scene" data-scene={scene === "desktop" && !wallpaper ? "silver" : scene} aria-hidden>
      {photo && <img src={`${convertFileSrc("", "thumb")}?p=${encodeURIComponent(wallpaper)}&s=1920&m=thumb&d=0&v=0`} crossOrigin="anonymous" alt="" draggable={false} onLoad={(e) => {
        const b = brightness(e.currentTarget);
        setVeil(b ? veils(b) : undefined);
        glassBehindChanged();
      }} />}
      {photo && <i className="lg-veil" style={veil} />}
    </div>
  );
}
