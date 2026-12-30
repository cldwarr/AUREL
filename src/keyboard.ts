import { closeTabAnimated } from "./components/TabStrip";
import { zoomView } from "./zoom";
import {
  copyPaths,
  copySelection,
  ctx,
  deleteSelection,
  goUp,
  invertSelection,
  newFolder,
  newTextFile,
  openInNewWindow,
  openItem,
  openSelection,
  paste,
  properties,
  refresh,
  selectAll,
  setView,
  startRename,
  toggleHidden,
  toggleQuickLook,
} from "./actions";
import { nativeMenu, itemMenu, backgroundMenu } from "./menus";
import { useSelection } from "./state/selection";
import { useSettings, type ViewMode } from "./state/settings";
import { canOpenInPlace, closeBranch, isOpen, openBranch } from "./state/tree";
import { comboOf } from "./lib/keys";
import { parent } from "./lib/path";
import { ui } from "./state/ui";
import { gridColumns } from "./views/interactions";
import { ws } from "./state/workspace";

const VIEWS: ViewMode[] = ["icons", "details", "columns", "gallery", "list"];

let typeAhead = "";
let typeTimer: number | undefined;

function moveFocus(delta: number, extend: boolean, absolute?: "home" | "end") {
  const { tab, items, sel } = ctx();
  if (!items.length) return;
  const cur = sel.focus ? items.findIndex((i) => i.path === sel.focus) : -1;
  let next: number;
  if (absolute === "home") next = 0;
  else if (absolute === "end") next = items.length - 1;
  else next = cur < 0 ? (delta > 0 ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, cur + delta));
  const path = items[next].path;
  const store = useSelection.getState();
  if (extend) store.select(tab.id, path, "range", items.map((i) => i.path));
  else store.select(tab.id, path, "replace");
}

/** → opens the focused folder in place, ← closes it or goes to the folder the item lies in. */
function stepTree(tab: string, open: boolean) {
  const { items, sel, path } = ctx();
  const item = items.find((i) => i.path === sel.focus);
  if (!item || item.location || !canOpenInPlace(path)) return;
  const isIn = isOpen(tab, item.path);
  if (open && item.isDir) {
    if (!isIn) void openBranch(tab, path, item);
    else moveFocus(1, false);
  } else if (!open && isIn) closeBranch(tab, item.path);
  else if (!open && item.depth) {
    const up = parent(item.path);
    if (up) useSelection.getState().select(tab, up, "replace");
  }
}

function pageSize() {
  return Math.max(1, Math.floor((window.innerHeight - 160) / 30));
}

function isTextInput(el: EventTarget | null) {
  const t = el as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable);
}

export function installKeyboard() {
  window.addEventListener("keydown", (e) => {
    const u = ui();
    const modal = document.querySelector<HTMLElement>(".modal-scrim [role=dialog]") ??
      document.querySelector<HTMLElement>(".scrim [role=dialog]");
    if (modal) {
      if (e.key === "Tab" && !u.menu) {
        const controls = Array.from(modal.querySelectorAll<HTMLElement>(
          'button, input, select, textarea, a[href], [tabindex]'
        )).filter(el => el.tabIndex >= 0 && !el.matches(":disabled") && el.getClientRects().length);
        const first = controls[0], last = controls.at(-1);
        if (!modal.contains(document.activeElement) || document.activeElement === (e.shiftKey ? first : last)) {
          e.preventDefault();
          (e.shiftKey ? last : first)?.focus();
        }
      }
      return;
    }
    if (e.key === "F6" && !ws().dual) {
      e.preventDefault();
      const sidebar = document.querySelector<HTMLElement>(".sidebar");
      const next = sidebar && !sidebar.contains(e.target as Node)
        ? sidebar.querySelector<HTMLElement>('.sb-row[aria-current]:not([inert] *)') ?? sidebar.querySelector<HTMLElement>(".sb-top .sb-row")
        : document.querySelector<HTMLElement>(".pane.active .toolbar button:not(:disabled)");
      next?.focus();
      return;
    }
    if (e.defaultPrevented || (e.target instanceof Element && e.target.closest("button, .sidebar") &&
        ["Enter", " ", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key))) return;
    if (u.confirm || u.prompt || u.settingsOpen || u.menu || u.paletteOpen || u.batchRename || u.duplicates) return;
    // quick open works from the address bar and the search field too; by key position, so in any layout
    if (comboOf(e) === useSettings.getState().quickOpenKey) {
      e.preventDefault();
      return u.set({ paletteOpen: true, quickLook: false });
    }
    if (isTextInput(e.target)) return;
    // only while the inline rename field is actually on screen (a stale state must not swallow every shortcut)
    if (u.renaming && document.querySelector(".rename-field")) return;

    const ctrl = e.ctrlKey || e.metaKey;
    // Keep typed text and Latin layouts intact. Fall back to the physical
    // shortcut on non-Latin layouts, as the shortcut recorder does.
    let key = e.key;
    if ((ctrl || e.altKey) && key.length === 1 && !/^[a-z]$/i.test(key)) {
      if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
      else if (e.code === "Comma") key = ",";
      else if (e.code === "Period") key = ".";
    }
    const { pane, tab } = ctx();
    const view = tab.view;
    const cols = view === "icons" ? (gridColumns.get(tab.id) ?? 1) : 1;
    const handled = () => {
      e.preventDefault();
      e.stopPropagation();
    };

    // ----- tabs & windows -----
    if (ctrl && !e.shiftKey && key.toLowerCase() === "t") return handled(), ws().newTab(pane, ctx().path);
    if (ctrl && e.shiftKey && key.toLowerCase() === "t") return handled(), ws().reopenClosed();
    if (ctrl && key.toLowerCase() === "w") return handled(), closeTabAnimated(pane, tab.id);
    if (ctrl && key === "Tab") return handled(), ws().cycleTab(pane, e.shiftKey ? -1 : 1);
    if (ctrl && !e.shiftKey && !e.altKey && key.toLowerCase() === "n") return handled(), openInNewWindow();
    if (ctrl && e.shiftKey && key.toLowerCase() === "n") return handled(), void newFolder();
    if (ctrl && e.altKey && key.toLowerCase() === "n") return handled(), void newTextFile();
    if (key === "F6" || (key === "Tab" && !ctrl && ws().dual)) {
      handled();
      if (ws().dual) ws().setActivePane(pane === "left" ? "right" : "left");
      return;
    }
    if (ctrl && e.shiftKey && key.toLowerCase() === "d") return handled(), ws().toggleDual();
    if (ctrl && !e.shiftKey && !e.altKey && e.code === "KeyU") return handled(), useSettings.getState().set({ mdSource: !useSettings.getState().mdSource });
    if (ctrl && key === ",") return handled(), ui().set({ settingsOpen: true });

    // ----- navigation -----
    if ((e.altKey && key === "ArrowLeft") || key === "BrowserBack" || (key === "Backspace" && !ctrl)) return handled(), ws().back(pane);
    if ((e.altKey && key === "ArrowRight") || key === "BrowserForward") return handled(), ws().forward(pane);
    if ((e.altKey && key === "ArrowUp") || (ctrl && key === "ArrowUp")) return handled(), goUp(pane);
    if (key === "F5" || (ctrl && key.toLowerCase() === "r")) return handled(), refresh(pane);
    if ((ctrl && key.toLowerCase() === "l") || (e.altKey && key.toLowerCase() === "d") || (key === "F4" && !e.altKey && !ctrl)) return handled(), ui().set({ focusAddress: Date.now() });
    if ((ctrl && key.toLowerCase() === "f") || key === "F3") return handled(), ui().set({ focusSearch: Date.now() });

    // ----- views -----
    if (ctrl && /^[1-5]$/.test(key)) return handled(), setView(VIEWS[Number(key) - 1], pane);
    // same ladder as Ctrl + wheel: Details ↔ List ↔ icons of every size
    if (ctrl && (key === "=" || key === "+")) return handled(), zoomView(pane, 1);
    if (ctrl && key === "-") return handled(), zoomView(pane, -1);
    if ((ctrl && key.toLowerCase() === "h") || (ctrl && e.shiftKey && key === ".")) return handled(), toggleHidden();
    if (e.altKey && key.toLowerCase() === "p") {
      handled();
      const s = useSettings.getState();
      return s.set({ showPreview: !s.showPreview });
    }
    if (ctrl && e.altKey && key.toLowerCase() === "s") {
      handled();
      const s = useSettings.getState();
      return s.set({ sidebarVisible: !s.sidebarVisible });
    }

    // ----- clipboard & edit -----
    if (ctrl && !e.shiftKey && key.toLowerCase() === "c") return handled(), void copySelection(false);
    if (ctrl && e.shiftKey && key.toLowerCase() === "c") return handled(), void copyPaths();
    if (ctrl && key.toLowerCase() === "x") return handled(), void copySelection(true);
    if (ctrl && key.toLowerCase() === "v") return handled(), void paste();
    if (ctrl && key.toLowerCase() === "a") return handled(), selectAll();
    if (ctrl && key.toLowerCase() === "i") return handled(), invertSelection();
    if (key === "Delete") return handled(), void deleteSelection(e.shiftKey);
    if (key === "F2") return handled(), startRename();
    if (e.altKey && key === "Enter") return handled(), properties();
    if (key === "Escape") {
      if (u.quickLook) return handled(), ui().set({ quickLook: false });
      if (u.transfersOpen) return handled(), ui().set({ transfersOpen: false });
      return handled(), useSelection.getState().clear(tab.id);
    }
    if (key === " " && !ctrl) return handled(), toggleQuickLook();
    if ((e.shiftKey && key === "F10") || key === "ContextMenu") {
      handled();
      const el = document.querySelector(".pane.active .selected.focused, .pane.active .selected") as HTMLElement | null;
      const r = el?.getBoundingClientRect();
      const x = r ? r.left + 40 : window.innerWidth / 2;
      const y = r ? r.bottom : window.innerHeight / 2;
      const { selected } = ctx();
      if (e.ctrlKey) return void nativeMenu(pane, selected, x, y);
      const items = selected.length ? itemMenu(pane, selected[0], selected, x, y) : backgroundMenu(pane, x, y);
      return ui().openMenu({ x, y, items });
    }

    // ----- open -----
    if (key === "Enter") {
      handled();
      return openSelection(ctrl);
    }

    // ----- selection movement -----
    const ext = e.shiftKey;
    if (view === "columns") {
      if (key === "ArrowLeft") return handled(), goUp(pane);
      if (key === "ArrowRight") {
        handled();
        const { selected } = ctx();
        if (selected.length === 1 && selected[0].isDir) openItem(selected[0]);
        return;
      }
    }
    if ((key === "ArrowRight" || key === "ArrowLeft") && (view === "details" || view === "list") && !ctrl && !e.altKey) {
      handled();
      return stepTree(tab.id, key === "ArrowRight");
    }
    if (key === "ArrowDown") return handled(), moveFocus(view === "gallery" ? 1 : cols, ext);
    if (key === "ArrowUp") return handled(), moveFocus(view === "gallery" ? -1 : -cols, ext);
    if (key === "ArrowRight" && (view === "icons" || view === "gallery")) return handled(), moveFocus(1, ext);
    if (key === "ArrowLeft" && (view === "icons" || view === "gallery")) return handled(), moveFocus(-1, ext);
    if (key === "Home") return handled(), moveFocus(0, ext, "home");
    if (key === "End") return handled(), moveFocus(0, ext, "end");
    if (key === "PageDown") return handled(), moveFocus(pageSize() * cols, ext);
    if (key === "PageUp") return handled(), moveFocus(-pageSize() * cols, ext);

    // ----- type to select -----
    if (key.length === 1 && !ctrl && !e.altKey && key !== " ") {
      clearTimeout(typeTimer);
      typeAhead += key.toLowerCase();
      typeTimer = window.setTimeout(() => (typeAhead = ""), 900);
      const { items, sel } = ctx();
      const start = typeAhead.length === 1 && sel.focus ? items.findIndex((i) => i.path === sel.focus) + 1 : 0;
      const ordered = [...items.slice(start), ...items.slice(0, start)];
      const hit = ordered.find((i) => i.name.toLowerCase().startsWith(typeAhead));
      if (hit) {
        handled();
        useSelection.getState().select(tab.id, hit.path, "replace");
      }
    }
  });

  // mouse back/forward buttons
  window.addEventListener("mouseup", (e) => {
    if (e.button === 3) ws().back(ws().activePane);
    if (e.button === 4) ws().forward(ws().activePane);
  });
}
