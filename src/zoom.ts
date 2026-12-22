import { setView } from "./actions";
import { t } from "./i18n";
import { useSettings } from "./state/settings";
import { activeTabOf, ws, type PaneId } from "./state/workspace";

/**
 * Ctrl + mouse wheel (and Ctrl +/−) zoom, like Explorer: one ladder from Compact List through List to
 * icons of every size. Over icons the size changes smoothly; the steps between views need a full
 * wheel notch, so a touchpad pinch does not flip views by accident.
 */
export const ICON_MIN = 48;
export const ICON_MAX = 256;
const NOTCH = 100;

let pending = 0;
let pendingPane: PaneId | null = null;

/** `steps` > 0 zooms in (bigger), < 0 out; fractions are allowed for icon sizes. */
export function zoomView(pane: PaneId, steps: number) {
  const tab = activeTabOf(pane);
  const s = useSettings.getState();
  if (tab.view === "icons") {
    if (steps < 0 && s.iconSize <= ICON_MIN) return stepView(pane, steps, () => setView("details", pane), t("List"));
    const size = Math.round(Math.min(ICON_MAX, Math.max(ICON_MIN, s.iconSize * Math.pow(1.13, steps))));
    if (size !== s.iconSize) s.set({ iconSize: size });
    pending = 0;
    return hud(pane, t("Icons · {size} px", { size }));
  }
  if (tab.view === "details") {
    if (steps > 0)
      return stepView(pane, steps, () => {
        s.set({ iconSize: ICON_MIN });
        setView("icons", pane);
      }, t("Icons · {size} px", { size: ICON_MIN }));
    return stepView(pane, steps, () => setView("list", pane), t("Compact List"));
  }
  if (tab.view === "list" && steps > 0) return stepView(pane, steps, () => setView("details", pane), t("List"));
}

/** View changes wait for a whole notch (accumulated), then happen once. */
function stepView(pane: PaneId, steps: number, run: () => void, label: string) {
  if (pendingPane !== pane || Math.sign(pending) !== Math.sign(steps)) pending = 0;
  pendingPane = pane;
  pending += steps;
  if (Math.abs(pending) < 1) return;
  pending = 0;
  run();
  hud(pane, label);
}

let hudTimer: number | undefined;
/** A small label in the middle of the pane that says where the zoom landed. */
function hud(pane: PaneId, text: string) {
  const host = document.querySelector<HTMLElement>(`.pane-slot[data-pane="${pane}"] .pane-body`) ?? document.querySelector<HTMLElement>(".pane-body");
  if (!host) return;
  let el = host.querySelector<HTMLElement>(".zoom-hud");
  if (!el) {
    el = document.createElement("div");
    el.className = "zoom-hud";
    host.appendChild(el);
  }
  el.textContent = text;
  el.classList.remove("hide");
  clearTimeout(hudTimer);
  hudTimer = window.setTimeout(() => el!.classList.add("hide"), 750);
}

/** Installs the Ctrl + wheel handler for the whole window (returns the remover). */
export function installWheelZoom() {
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    // never let the web view zoom the whole page
    e.preventDefault();
    const slot = (e.target as HTMLElement | null)?.closest?.<HTMLElement>(".pane-slot[data-pane]");
    if (!slot) return;
    const pane = slot.dataset.pane as PaneId;
    if (!ws().dual && pane === "right") return;
    const unit = e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 800 : 1;
    zoomView(pane, (-e.deltaY * unit) / NOTCH);
  };
  window.addEventListener("wheel", onWheel, { passive: false });
  return () => window.removeEventListener("wheel", onWheel);
}
