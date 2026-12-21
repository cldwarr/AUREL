import { lang, plural, t } from "../i18n";

const units = ["bytes", t("KB"), t("MB"), t("GB"), t("TB"), t("PB")];

const numFmt = [0, 1, 2].map(
  (d) => new Intl.NumberFormat(lang === "ru" ? "ru-RU" : "en-US", { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: false }),
);

export function formatSize(bytes: number, exact = false): string {
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return plural(bytes, "byte");
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const digits = v >= 100 ? 0 : v >= 10 ? 1 : 2;
  // the UI language decides the decimal separator ("1,31 ГБ" in Russian)
  const s = `${numFmt[digits].format(Number(v.toFixed(digits)))} ${units[i]}`;
  return exact ? `${s} (${plural(bytes, "byte")})` : s;
}

// the regional format of Windows where it is in the language of the interface (English (UK), …)
const locale = navigator.language.toLowerCase().startsWith(lang) ? undefined : lang === "ru" ? "ru-RU" : "en-GB";
const dateFmt = new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric" });
const timeFmt = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
const fullFmt = new Intl.DateTimeFormat(locale, { dateStyle: "full", timeStyle: "medium" });
const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });

export function formatDate(ms: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ms >= startOfDay) return t("Today, {time}", { time: timeFmt.format(d) });
  if (ms >= startOfDay - 86_400_000) return t("Yesterday, {time}", { time: timeFmt.format(d) });
  return `${dateFmt.format(d)}, ${timeFmt.format(d)}`;
}

export function formatDateFull(ms: number): string {
  return ms ? fullFmt.format(new Date(ms)) : "—";
}

export function formatRelative(ms: number): string {
  const diff = (ms - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(Math.round(diff), "second");
  if (abs < 3600) return rtf.format(Math.round(diff / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), "hour");
  return rtf.format(Math.round(diff / 86400), "day");
}

export function formatDuration(secs: number | null): string {
  if (secs == null || !Number.isFinite(secs)) return t("Estimating…");
  if (secs < 1) return t("Almost done");
  if (secs < 60) return t("{n} sec left", { n: Math.ceil(secs) });
  if (secs < 3600) return t("{n} min left", { n: Math.ceil(secs / 60) });
  const h = Math.floor(secs / 3600);
  return t("{h} h {m} min left", { h, m: Math.ceil((secs % 3600) / 60) });
}

export function formatSpeed(bps: number): string {
  return bps > 0 ? `${formatSize(bps)}/s` : "";
}

export { plural };
