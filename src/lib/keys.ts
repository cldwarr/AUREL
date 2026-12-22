/**
 * Key combinations the user can choose. Written as "Ctrl+Alt+Shift+KeyK": modifiers in this order, then the
 * key by its place on the keyboard (`KeyboardEvent.code`), so it works in every layout. The same text is
 * understood by the system-wide shortcut on the Rust side.
 */
import { t } from "../i18n";

const MODIFIERS = new Set(["Control", "Alt", "Shift", "Meta", "AltGraph", "CapsLock", "NumLock", "Dead"]);

/** The combination of a key press; null while only modifiers are down. */
export function comboOf(e: KeyboardEvent | React.KeyboardEvent): string | null {
  if (MODIFIERS.has(e.key) || !e.code) return null;
  return [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.code].filter(Boolean).join("+");
}

const NAMES: Record<string, string> = {
  Space: t("Space"),
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
};
const keyName = (code: string) => NAMES[code] ?? code.replace(/^(Key|Digit)/, "").replace(/^Numpad/, "Num ");

/** The keys of a combination, as they are written on them. */
export const comboKeys = (combo: string) => combo.split("+").map((k) => (k === "Ctrl" || k === "Alt" || k === "Shift" ? k : keyName(k)));
export const comboLabel = (combo: string) => comboKeys(combo).join("+");

/** What keyboard.ts and Windows do already. */
const TAKEN = new Set(
  [
    "Ctrl+KeyT Ctrl+Shift+KeyT Ctrl+KeyW Ctrl+Tab Ctrl+Shift+Tab Ctrl+KeyN Ctrl+Shift+KeyN Ctrl+Alt+KeyN Ctrl+Shift+KeyD Ctrl+Comma",
    "Alt+ArrowLeft Alt+ArrowRight Alt+ArrowUp Ctrl+ArrowUp Ctrl+KeyR Ctrl+KeyL Alt+KeyD Ctrl+KeyF Ctrl+KeyH Ctrl+Shift+Period Alt+KeyP Ctrl+Alt+KeyS",
    "Ctrl+Digit1 Ctrl+Digit2 Ctrl+Digit3 Ctrl+Digit4 Ctrl+Digit5 Ctrl+Equal Ctrl+Shift+Equal Ctrl+Minus Ctrl+NumpadAdd Ctrl+NumpadSubtract",
    "Ctrl+KeyC Ctrl+Shift+KeyC Ctrl+KeyX Ctrl+KeyV Ctrl+KeyA Ctrl+KeyI Ctrl+KeyU Alt+Enter Ctrl+Enter Shift+F10 Ctrl+Shift+F10",
    "F2 F3 F4 F5 F6 Alt+F4 Alt+Tab Alt+Escape Ctrl+Escape Ctrl+Shift+Escape Ctrl+Alt+Delete Shift+Delete",
  ]
    .join(" ")
    .split(" "),
);

/** Why a combination cannot be used, or null when it can. */
export function comboProblem(combo: string): string | null {
  if (TAKEN.has(combo)) return t("{keys} already does something else", { keys: comboLabel(combo) });
  const code = combo.split("+").pop()!;
  const plain = !/^(Ctrl|Alt)\+/.test(combo);
  // on its own only a key that types nothing and moves nothing
  if (plain && !/^(F\d{1,2}|Insert|Pause|ScrollLock)$/.test(code)) return t("{keys} is needed for typing and moving: add Ctrl or Alt, or take a key like F1", { keys: comboLabel(combo) });
  return null;
}
