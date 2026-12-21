
import { t } from "../i18n";/** File kind classification (for labels, preview routing and Gallery/Quick Look). */

export type Category = "folder" | "image" | "video" | "audio" | "text" | "code" | "pdf" | "archive" | "document" | "app" | "other";

export const extGroups: Record<Exclude<Category, "folder" | "other">, string[]> = {
  image: ["jpg", "jpeg", "png", "gif", "webp", "bmp", "ico", "svg", "avif", "tif", "tiff", "heic", "heif", "jfif"],
  video: ["mp4", "m4v", "mov", "webm", "mkv", "avi", "wmv", "mpg", "mpeg", "3gp", "ts"],
  audio: ["mp3", "wav", "flac", "m4a", "aac", "ogg", "opus", "wma", "aiff"],
  text: ["txt", "md", "markdown", "log", "csv", "tsv", "ini", "cfg", "conf", "nfo", "rtf", "env", "gitignore", "editorconfig"],
  code: [
    "js", "mjs", "cjs", "ts", "tsx", "jsx", "json", "jsonc", "yaml", "yml", "toml", "xml", "html", "htm", "css", "scss", "less",
    "rs", "go", "py", "rb", "php", "java", "kt", "kts", "c", "h", "cpp", "hpp", "cc", "cs", "fs", "swift", "m", "mm", "lua",
    "sh", "bash", "zsh", "ps1", "psm1", "bat", "cmd", "sql", "vue", "svelte", "dart", "r", "pl", "gradle", "cmake", "proto",
  ],
  pdf: ["pdf"],
  archive: ["zip", "7z", "rar", "tar", "gz", "tgz", "bz2", "xz", "zst", "cab", "iso"],
  document: ["doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "pages", "numbers", "key", "epub"],
  app: ["exe", "msi", "msix", "appx", "lnk", "url", "com", "scr"],
};

const byExt = new Map<string, Category>();
for (const [cat, exts] of Object.entries(extGroups)) for (const e of exts) byExt.set(e, cat as Category);

export function categoryOf(ext: string, isDir: boolean): Category {
  if (isDir) return "folder";
  return byExt.get(ext) ?? "other";
}

const labels: Record<string, string> = {
  pdf: t("PDF Document"), zip: t("ZIP Archive"), "7z": t("7-Zip Archive"), rar: t("RAR Archive"), exe: t("Application"), msi: t("Windows Installer"),
  lnk: t("Shortcut"), url: t("Internet Shortcut"), txt: t("Text Document"), md: t("Markdown Document"), json: t("JSON File"),
  docx: t("Word Document"), doc: t("Word Document"), xlsx: t("Excel Spreadsheet"), xls: t("Excel Spreadsheet"), pptx: t("PowerPoint Presentation"),
  png: t("PNG Image"), jpg: t("JPEG Image"), jpeg: t("JPEG Image"), gif: t("GIF Image"), webp: t("WebP Image"), svg: t("SVG Image"), heic: t("HEIC Image"),
  mp4: t("MPEG-4 Video"), mov: t("QuickTime Video"), mkv: t("Matroska Video"), mp3: t("MP3 Audio"), wav: t("WAVE Audio"), flac: t("FLAC Audio"),
  html: t("HTML Document"), css: t("CSS Stylesheet"), js: t("JavaScript File"), ts: t("TypeScript File"), rs: t("Rust Source"), py: t("Python Script"),
  dll: t("Application Extension"), sys: t("System File"), ini: t("Configuration Settings"), log: t("Log File"), iso: t("Disc Image"),
};

export function kindLabel(ext: string, isDir: boolean, link = 0): string {
  if (link === 2) return t("Junction");
  if (link === 1) return isDir ? t("Folder Link") : t("Symbolic Link");
  if (isDir) return t("Folder");
  if (!ext) return t("File");
  return labels[ext] ?? t("{ext} File", { ext: ext.toUpperCase() });
}

/** Types the Shell can thumbnail (images, videos, PDFs, Office …) — used by icon/gallery views. */
export function hasThumbnail(cat: Category): boolean {
  return cat === "image" || cat === "video" || cat === "pdf" || cat === "document";
}

/** Formats the WebView can render natively from the asset protocol. */
export function webPreviewable(ext: string): "image" | "video" | "audio" | "pdf" | null {
  if (["jpg", "jpeg", "png", "gif", "webp", "bmp", "ico", "svg", "avif", "jfif"].includes(ext)) return "image";
  if (["mp4", "m4v", "webm", "mov", "ogv"].includes(ext)) return "video";
  if (["mp3", "wav", "flac", "m4a", "aac", "ogg", "opus"].includes(ext)) return "audio";
  if (ext === "pdf") return "pdf";
  return null;
}
