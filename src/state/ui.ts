import type { LucideIcon } from "lucide-react";
import { create } from "zustand";
import type { FsError } from "../ipc/types";
import type { FileItem } from "./listing";
import { t, trError } from "../i18n";

export interface MenuItem {
  id: string;
  label: string;
  shortcut?: string;
  icon?: string;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  /** one choice among several (Select): the chosen one has a check mark and the focus */
  selected?: boolean;
  separator?: boolean;
  submenu?: MenuItem[];
  run?: () => void;
  /** A row of colour dots instead of a label (Folder Colour). null = no colour. */
  swatches?: { value: string | null; color: string; label: string; selected?: boolean }[];
  onSwatch?: (value: string | null) => void;
  /** A row of buttons, an icon over a word (Cut, Copy, Rename, Delete). */
  buttons?: { id: string; label: string; icon: LucideIcon; title?: string; disabled?: boolean; danger?: boolean; run: () => void }[];
}

export interface ContextMenuState {
  x: number;
  y: number;
  items: MenuItem[];
  /** the drop-down button (Select) the menu belongs to */
  owner?: string;
}

export interface Toast {
  id: number;
  message: string;
  tone: "info" | "error" | "success";
  action?: { label: string; run: () => void };
}

export interface PromptState {
  title: string;
  /** Optional explanation under the title. */
  message?: string;
  value: string;
  placeholder?: string;
  confirmLabel?: string;
  resolve: (value: string | null) => void;
}

export interface ConfirmState {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  resolve: (ok: boolean) => void;
}

interface UiStore {
  menu: ContextMenuState | null;
  toasts: Toast[];
  confirm: ConfirmState | null;
  prompt: PromptState | null;
  renaming: { tab: string; path: string } | null;
  /** Items in the batch rename dialog (null: closed). */
  batchRename: FileItem[] | null;
  /** Folders searched by the duplicate finder (null: closed). */
  duplicates: string[] | null;
  quickLook: boolean;
  settingsOpen: boolean;
  /** Quick open (Ctrl+K unless other keys were chosen). */
  paletteOpen: boolean;
  transfersOpen: boolean;
  infoPath: string | null;
  focusAddress: number;
  focusSearch: number;
  openMenu: (m: ContextMenuState) => void;
  closeMenu: () => void;
  toast: (message: string, tone?: Toast["tone"], action?: Toast["action"]) => void;
  dismissToast: (id: number) => void;
  set: (patch: Partial<Omit<UiStore, "set">>) => void;
}

let toastSeq = 0;

export const useUi = create<UiStore>((set) => ({
  menu: null,
  toasts: [],
  confirm: null,
  prompt: null,
  renaming: null,
  batchRename: null,
  duplicates: null,
  quickLook: false,
  settingsOpen: false,
  paletteOpen: false,
  transfersOpen: false,
  infoPath: null,
  focusAddress: 0,
  focusSearch: 0,
  openMenu: (menu) => set({ menu }),
  closeMenu: () => set({ menu: null }),
  toast: (message, tone = "info", action) => {
    const id = ++toastSeq;
    set((s) => ({
      toasts: [...s.toasts.filter((item, index) => item.tone === "error" || index >= s.toasts.length - 3),
        { id, message, tone, action }],
    }));
    if (tone === "error") return;
    window.setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), action ? 7000 : 4200);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  set: (patch) => set(patch),
}));

export const ui = () => useUi.getState();

export function confirmDialog(opts: Omit<ConfirmState, "resolve">): Promise<boolean> {
  return new Promise((resolve) => ui().set({ confirm: { ...opts, resolve } }));
}

export function promptDialog(opts: Omit<PromptState, "resolve">): Promise<string | null> {
  return new Promise((resolve) => ui().set({ prompt: { ...opts, resolve } }));
}

/** Shows an error. With `elevate`, "Access denied" offers to retry with administrator rights. */
export function reportError(e: unknown, context?: string, elevate?: () => Promise<unknown>) {
  const err = e as FsError;
  if (err?.kind === "Cancelled") return;
  const detail = trError(err?.message ?? String(e));
  const msg = err?.path && !detail.includes(err.path) ? detail + "\n" + err.path : detail;
  const action =
    elevate && err?.kind === "PermissionDenied"
      ? { label: t("Retry as Administrator"), run: () => void elevate().catch((e2) => reportError(e2, context)) }
      : undefined;
  ui().toast(context ? `${context}: ${msg}` : msg, "error", action);
  console.error(context, e);
}
