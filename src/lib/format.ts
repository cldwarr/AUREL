const units = ["bytes", "KB", "MB", "GB", "TB", "PB"];

export function formatSize(bytes: number, exact = false): string {
  if (!Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? "byte" : "bytes"}`;
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const s = `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[i]}`;
  return exact ? `${s} (${bytes.toLocaleString()} bytes)` : s;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "short", day: "numeric" });
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const fullFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "medium" });
const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

export function formatDate(ms: number): string {
  if (!ms) return "—";
  const d = new Date(ms);
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (ms >= startOfDay) return `Today, ${timeFmt.format(d)}`;
  if (ms >= startOfDay - 86_400_000) return `Yesterday, ${timeFmt.format(d)}`;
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
  if (secs == null || !Number.isFinite(secs)) return "Estimating…";
  if (secs < 1) return "Almost done";
  if (secs < 60) return `${Math.ceil(secs)} sec left`;
  if (secs < 3600) return `${Math.ceil(secs / 60)} min left`;
  const h = Math.floor(secs / 3600);
  return `${h} h ${Math.ceil((secs % 3600) / 60)} min left`;
}

export function formatSpeed(bps: number): string {
  return bps > 0 ? `${formatSize(bps)}/s` : "";
}

export function plural(n: number, one: string, many = one + "s"): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}
