/** File kind classification (for labels, preview routing and Gallery/Quick Look). */

export type Category = "folder" | "image" | "video" | "audio" | "text" | "code" | "pdf" | "archive" | "document" | "app" | "other";

const groups: Record<Exclude<Category, "folder" | "other">, string[]> = {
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
for (const [cat, exts] of Object.entries(groups)) for (const e of exts) byExt.set(e, cat as Category);

export function categoryOf(ext: string, isDir: boolean): Category {
  if (isDir) return "folder";
  return byExt.get(ext) ?? "other";
}

const labels: Record<string, string> = {
  pdf: "PDF Document", zip: "ZIP Archive", "7z": "7-Zip Archive", rar: "RAR Archive", exe: "Application", msi: "Windows Installer",
  lnk: "Shortcut", url: "Internet Shortcut", txt: "Text Document", md: "Markdown Document", json: "JSON File",
  docx: "Word Document", doc: "Word Document", xlsx: "Excel Spreadsheet", xls: "Excel Spreadsheet", pptx: "PowerPoint Presentation",
  png: "PNG Image", jpg: "JPEG Image", jpeg: "JPEG Image", gif: "GIF Image", webp: "WebP Image", svg: "SVG Image", heic: "HEIC Image",
  mp4: "MPEG-4 Video", mov: "QuickTime Video", mkv: "Matroska Video", mp3: "MP3 Audio", wav: "WAVE Audio", flac: "FLAC Audio",
  html: "HTML Document", css: "CSS Stylesheet", js: "JavaScript File", ts: "TypeScript File", rs: "Rust Source", py: "Python Script",
  dll: "Application Extension", sys: "System File", ini: "Configuration Settings", log: "Log File", iso: "Disc Image",
};

export function kindLabel(ext: string, isDir: boolean, link = 0): string {
  if (link === 2) return "Junction";
  if (link === 1) return isDir ? "Folder Link" : "Symbolic Link";
  if (isDir) return "Folder";
  if (!ext) return "File";
  return labels[ext] ?? `${ext.toUpperCase()} File`;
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
