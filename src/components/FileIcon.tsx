import { convertFileSrc } from "@tauri-apps/api/core";
import { memo, useState } from "react";
import { categoryOf, hasThumbnail } from "../lib/filetypes";
import type { FileItem } from "../state/listing";
import { useSettings } from "../state/settings";
import { folderGlyphOf } from "../state/system";

const dpr = () => Math.min(3, Math.max(1, Math.round(window.devicePixelRatio * 4) / 4));

/** Generic types share one icon per extension: reuse one URL so the browser cache hits. */
const iconUrlByExt = new Map<string, string>();
const PER_FILE = new Set(["exe", "lnk", "ico", "url", "cur", "ani", "msc", "scr", "cpl", ""]);

function thumbUrl(path: string, px: number, mode: "icon" | "thumb" | "best", isDir: boolean, version = 0) {
  const base = convertFileSrc("", "thumb");
  const q = `p=${encodeURIComponent(path)}&s=${px}&m=${mode}&d=${isDir ? 1 : 0}&v=${version}`;
  return `${base}?${q}`;
}

export function iconUrl(item: Pick<FileItem, "path" | "ext" | "isDir">, size: number) {
  const px = Math.round(size * dpr());
  if (item.isDir || PER_FILE.has(item.ext)) return thumbUrl(item.path, px, "icon", item.isDir);
  const key = `${item.ext}|${px}`;
  let url = iconUrlByExt.get(key);
  if (!url) {
    url = thumbUrl(item.path, px, "icon", false);
    iconUrlByExt.set(key, url);
  }
  return url;
}

export function previewUrl(item: Pick<FileItem, "path" | "modified" | "isDir">, size: number, mode: "thumb" | "best" = "best") {
  return thumbUrl(item.path, Math.round(size * dpr()), mode, item.isDir, item.modified);
}

export type FolderGlyph =
  | "home"
  | "desktop"
  | "downloads"
  | "documents"
  | "pictures"
  | "music"
  | "videos"
  | "screenshots"
  | "contacts"
  | "favorites"
  | "links"
  | "games"
  | "searches"
  | "cloud"
  | "objects3d"
  | "link"
  | undefined;
export type Glyph = Exclude<FolderGlyph, undefined>;

/** Line glyphs drawn in a 12×12 box (round caps). */
const glyphs: Record<Glyph, string> = {
  home: "M1.8 6.1 6 2.6l4.2 3.5M3.1 5.2v4.9h5.8V5.2M5 10.1V7.5h2v2.6",
  desktop: "M1.6 2.4h8.8v5.8H1.6zM4.2 10.3h3.6M6 8.2v2.1",
  downloads: "M6 1.6v6.4M3.2 5.4 6 8.2l2.8-2.8M2.4 10.4h7.2",
  documents: "M3 1.5h4l2.5 2.5v6.5H3zM7 1.5V4h2.5M4.6 6.3h3.1M4.6 8.3h3.1",
  pictures: "M1.6 2.4h8.8v7.2H1.6zM1.6 8.3l2.7-2.5 2 1.8 1.5-1.3 2.6 2.2M8 4.4h.01",
  music: "M4.3 9.1V3l5.3-1.2v5.9M4.3 9.1a1.45 1.45 0 1 1-1.45-1.4 1.45 1.45 0 0 1 1.45 1.4M9.6 7.7a1.45 1.45 0 1 1-1.45-1.4 1.45 1.45 0 0 1 1.45 1.4",
  videos: "M1.4 3h6.5v6H1.4zM7.9 5.1l2.7-1.6v5l-2.7-1.6",
  screenshots: "M1.5 3.9h2l1-1.5h3l1 1.5h2v5.7h-9zM6 8.1a1.6 1.6 0 1 0 0-3.2 1.6 1.6 0 0 0 0 3.2",
  contacts: "M6 5.7a2.05 2.05 0 1 0 0-4.1 2.05 2.05 0 0 0 0 4.1M2.3 10.4c.4-2 1.8-3.1 3.7-3.1s3.3 1.1 3.7 3.1",
  favorites: "M6 1.5l1.35 2.75 3.05.45-2.2 2.15.5 3.05L6 8.45 3.3 9.9l.5-3.05L1.6 4.7l3.05-.45z",
  links: "M5.1 6.9l1.8-1.8M5.6 3.9l.8-.8a2 2 0 0 1 2.8 2.8l-.8.8M6.4 8.1l-.8.8a2 2 0 0 1-2.8-2.8l.8-.8",
  games: "M3.5 3.7h5a2.2 2.2 0 0 1 2.1 1.6l.6 2.5a1.3 1.3 0 0 1-2.2 1.2L7.8 7.7H4.2L3 9a1.3 1.3 0 0 1-2.2-1.2l.6-2.5a2.2 2.2 0 0 1 2.1-1.6zM3.7 5v1.8M2.8 5.9h1.8M8.2 5.5h.01M9 6.4h.01",
  searches: "M5.1 8.5a3.3 3.3 0 1 0 0-6.6 3.3 3.3 0 0 0 0 6.6M7.5 7.6l2.8 2.8",
  cloud: "M3.3 9.4h5.5a2.25 2.25 0 0 0 .3-4.5 3.05 3.05 0 0 0-5.9.6A1.95 1.95 0 0 0 3.3 9.4z",
  objects3d: "M6 1.4l4.1 2.3v4.6L6 10.6 1.9 8.3V3.7zM1.9 3.7 6 6l4.1-2.3M6 6v4.6",
  link: "M3.5 8.5l5-5M5 3.5h3.5V7",
};

/** Emblem colours, close to the ones Windows uses for its known folders. */
export const glyphColors: Record<Glyph, string> = {
  home: "#f0a130",
  desktop: "#2f8cf0",
  downloads: "#1fae63",
  documents: "#7186a3",
  pictures: "#2aa3ea",
  music: "#f06a2f",
  videos: "#8c5ce8",
  screenshots: "#2aa3ea",
  contacts: "#3d7fea",
  favorites: "#f2b10f",
  links: "#4b8bd6",
  games: "#3aa857",
  searches: "#7186a3",
  cloud: "#1f8fe5",
  objects3d: "#7c8da6",
  link: "#4b8bd6",
};

/** A glyph whose 12×12 box is centred on (cx, cy) with side `side`, in the 24×24 icon box. */
function placed(g: Glyph, cx: number, cy: number, side: number, stroke: string, width: number) {
  const k = side / 12;
  return (
    <path
      d={glyphs[g]}
      transform={`translate(${cx - 6 * k} ${cy - 6 * k}) scale(${k})`}
      fill="none"
      stroke={stroke}
      strokeWidth={width / k}
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  );
}

/** Coloured line symbol for special folders in the sidebar, like Explorer's navigation pane. */
export const FolderSymbol = memo(function FolderSymbol({ glyph, size = 16 }: { glyph: Glyph; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="folder-symbol">
      {placed(glyph, 12, 12, 21, glyphColors[glyph], 2)}
    </svg>
  );
});

/**
 * AUREL folder icon: an original two-layer folder in the folder colour (accent by default, see
 * Settings → Folder colour; a single folder can have its own `color`). Special folders carry an
 * emblem: a coloured card with a white glyph on large icons, a coloured badge on small ones.
 */
export const FolderIcon = memo(function FolderIcon({ size, glyph, open, color }: { size: number; glyph?: FolderGlyph; open?: boolean; color?: string }) {
  const style = color ? ({ "--folder-base": color } as React.CSSProperties) : undefined;
  const big = size >= 28;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="folder-icon" style={style}>
      <path d="M2.5 6.6c0-1.2.9-2.1 2.1-2.1h4.2c.6 0 1.1.2 1.5.6l1.2 1.2h7.9c1.2 0 2.1.9 2.1 2.1v1.1h-19z" fill="var(--folder-back)" />
      <path
        d={open ? "M2.5 9.2c0-.7.6-1.2 1.3-1.2h17.5c.8 0 1.3.7 1.1 1.4l-1.9 8.3c-.2.8-.9 1.3-1.7 1.3H4.6c-1.2 0-2.1-.9-2.1-2.1z" : "M2.5 8.9c0-.8.6-1.4 1.4-1.4h16.2c.8 0 1.4.6 1.4 1.4v8.5c0 1.2-.9 2.1-2.1 2.1H4.6c-1.2 0-2.1-.9-2.1-2.1z"}
        fill="var(--folder-front)"
      />
      <path d="M2.5 9.3h19" stroke="rgba(255,255,255,.35)" strokeWidth=".6" />
      {glyph === "link" ? (
        // symbolic links / junctions: a small arrow badge in the corner, like Explorer's overlay
        <g>
          <rect x="2.4" y="13.2" width="7" height="7" rx="1.6" fill="var(--surface)" stroke="var(--separator-strong)" strokeWidth=".4" />
          {placed("link", 5.9, 16.7, 6, "var(--text)", 1.1)}
        </g>
      ) : glyph && big ? (
        <g>
          <rect x="7.3" y="10.2" width="9.4" height="7.8" rx="1.8" fill={glyphColors[glyph]} />
          <rect x="7.3" y="10.2" width="9.4" height="7.8" rx="1.8" fill="url(#aurel-emblem-shine)" />
          {placed(glyph, 12, 14.1, 6.6, "#fff", 0.95)}
        </g>
      ) : glyph ? (
        <g>
          <circle cx="17.4" cy="16.2" r="5.8" fill={glyphColors[glyph]} stroke="var(--surface)" strokeWidth="1.2" />
          {placed(glyph, 17.4, 16.2, 7.4, "#fff", 1.3)}
        </g>
      ) : null}
    </svg>
  );
});

/** Shared gradient for the emblem highlight; rendered once by App. */
export function IconDefs() {
  return (
    <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden>
      <defs>
        <linearGradient id="aurel-emblem-shine" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".3" />
          <stop offset=".6" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
    </svg>
  );
}

/** The colour a user gave this folder (context menu → Folder Colour), if any. */
export function useFolderColor(path: string) {
  return useSettings((s) => s.folderColors[path.toLowerCase()]);
}

interface Props {
  item: FileItem;
  size: number;
  /** Show real thumbnails (icon / gallery views). */
  thumbnail?: boolean;
  /** Overrides the emblem worked out from the path. */
  glyph?: FolderGlyph;
}

/** Shell icon or thumbnail, with the AUREL folder for folders. */
export const FileIcon = memo(function FileIcon({ item, size, thumbnail, glyph }: Props) {
  const [failed, setFailed] = useState(false);
  // right after sign-in or a start Windows can refuse an icon it has a moment later
  const [again, setAgain] = useState(0);
  const color = useFolderColor(item.isDir ? item.path : "");
  const plainFolder = item.isDir && item.link !== 3;
  if (plainFolder) {
    return <FolderIcon size={size} glyph={glyph ?? folderGlyphOf(item.path) ?? (item.link ? "link" : undefined)} color={color} />;
  }
  const cat = categoryOf(item.ext, item.isDir);
  const useThumb = thumbnail && !failed && hasThumbnail(cat) && size >= 48;
  const src = useThumb ? previewUrl(item, size, "best") : iconUrl(item, size);
  return (
    <img
      className={useThumb ? "file-thumb" : "file-icon"}
      src={again ? `${src}&r=${again}` : src}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      draggable={false}
      alt=""
      onError={() => (useThumb ? setFailed(true) : again < 3 && window.setTimeout(() => setAgain(again + 1), 500 * (again + 1)))}
    />
  );
});
