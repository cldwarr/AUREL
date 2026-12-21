/**
 * Tiny localization layer.
 *
 * Keys are the English strings themselves, so untranslated text still reads correctly. Placeholders
 * use `{name}`. The language is fixed for the lifetime of the page: it is read once, before any other
 * module evaluates, and changing it in Settings reloads the window. That makes module-level tables
 * (file kinds, column titles) safe to translate at import time.
 */
import { ru, ruNouns } from "./ru";

export type Language = "system" | "en" | "ru";
export type Lang = "en" | "ru";

const SETTINGS_KEY = "aurel.settings.v1";

function detect(): Lang {
  let choice: Language = "system";
  try {
    choice = (JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}").language as Language) ?? "system";
  } catch {
    /* defaults */
  }
  if (choice === "en" || choice === "ru") return choice;
  return /^ru\b/i.test(navigator.language) ? "ru" : "en";
}

export const lang: Lang = detect();
document.documentElement.lang = lang;

const missing = new Set<string>();

/** Translates `s` and fills `{name}` placeholders from `vars`. */
export function t(s: string, vars?: Record<string, string | number>): string {
  let out = s;
  if (lang === "ru") {
    const tr = ru[s];
    if (tr !== undefined) out = tr;
    else if (import.meta.env.DEV && !missing.has(s)) {
      missing.add(s);
      (window as unknown as { __i18nMissing: string[] }).__i18nMissing = [...missing];
    }
  }
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? fmt(vars[k]) : m));
  return out;
}

const fmt = (v: string | number) => (typeof v === "number" ? v.toLocaleString() : v);

/** Russian plural form index: 1 файл, 2 файла, 5 файлов. */
function ruForm(n: number): 0 | 1 | 2 {
  const a = Math.abs(n) % 100;
  const b = a % 10;
  if (a > 10 && a < 20) return 2;
  if (b === 1) return 0;
  if (b >= 2 && b <= 4) return 1;
  return 2;
}

/** "3 items" / "3 элемента". `one` is the English singular noun and the lookup key for other languages. */
export function plural(n: number, one: string, many = one + "s"): string {
  if (lang === "ru") {
    const forms = ruNouns[one];
    if (forms) return `${n.toLocaleString()} ${forms[ruForm(n)]}`;
  }
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

/** Changes the UI language: saves it straight away and reloads the window. */
export function setLanguage(l: Language) {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}");
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ ...s, language: l }));
  } catch {
    /* ignore */
  }
  location.reload();
}

/** Backend (Rust) error messages are English sentences: translate the known ones, keep OS text as is. */
export function trError(msg: string): string {
  if (lang === "en" || !msg) return msg;
  let m = /^“(.+)” already exists in this folder\.$/.exec(msg);
  if (m) return t("“{name}” already exists in this folder.", { name: m[1] });
  m = /^“(.+)” is a reserved device name\.$/.exec(msg);
  if (m) return t("“{name}” is a reserved device name.", { name: m[1] });
  m = /^A file name can't contain (.+)\. Characters/.exec(msg);
  if (m) return t("A file name can't contain {chars}.", { chars: m[1] === "control characters" ? t("control characters") : m[1] }) + " " + t("Characters < > : \" / \\ | ? * are not allowed.");
  m = /^Couldn't write the archive: (.+)$/.exec(msg);
  if (m) return t("Couldn't write the archive: {error}", { error: m[1] });
  m = /^The archive is damaged: (.+)$/.exec(msg);
  if (m) return t("The archive is damaged: {error}", { error: m[1] });
  return ru[msg] ?? msg;
}
