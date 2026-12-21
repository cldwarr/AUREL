import { convertFileSrc } from "@tauri-apps/api/core";
import { memo, useState } from "react";
import { categoryOf, hasThumbnail } from "../lib/filetypes";
import type { FileItem } from "../state/listing";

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

export type FolderGlyph = "home" | "desktop" | "downloads" | "documents" | "pictures" | "music" | "videos" | "link" | undefined;

const glyphs: Record<Exclude<FolderGlyph, undefined>, string> = {
  home: "M12 7.2 7 11v5.2h3.4v-3.1h3.2v3.1H17V11z",
  desktop: "M7 8.5h10v6H7zM10.5 16.5h3M12 14.5v2",
  downloads: "M12 8v7M9 12.5l3 3 3-3M8.5 17h7",
  documents: "M9 8h4.5L16 10.5V17H9zM13.5 8v2.5H16",
  pictures: "M8 9h8v7H8zM8 14.5l2.4-2.2 2 1.8 1.6-1.4 2 1.8",
  music: "M10.5 15.5V9l5-1.2v6.2M10.5 15.5a1.4 1.4 0 1 1-1.4-1.3M15.5 14a1.4 1.4 0 1 1-1.4-1.3",
  videos: "M8 9.5h6.5v5H8zM14.5 11.2l2.5-1.5v4.6l-2.5-1.5",
  link: "M10.5 13.5l3-3M11.6 9.6l.9-.9a2 2 0 0 1 2.8 2.8l-.9.9M12.4 14.4l-.9.9a2 2 0 0 1-2.8-2.8l.9-.9",
};

/** AUREL folder icon: an original two-layer folder drawn in the accent color. */
export const FolderIcon = memo(function FolderIcon({ size, glyph, open }: { size: number; glyph?: FolderGlyph; open?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden className="folder-icon">
      <path d="M2.5 6.6c0-1.2.9-2.1 2.1-2.1h4.2c.6 0 1.1.2 1.5.6l1.2 1.2h7.9c1.2 0 2.1.9 2.1 2.1v1.1h-19z" fill="var(--folder-back)" />
      <path
        d={open ? "M2.5 9.2c0-.7.6-1.2 1.3-1.2h17.5c.8 0 1.3.7 1.1 1.4l-1.9 8.3c-.2.8-.9 1.3-1.7 1.3H4.6c-1.2 0-2.1-.9-2.1-2.1z" : "M2.5 8.9c0-.8.6-1.4 1.4-1.4h16.2c.8 0 1.4.6 1.4 1.4v8.5c0 1.2-.9 2.1-2.1 2.1H4.6c-1.2 0-2.1-.9-2.1-2.1z"}
        fill="var(--folder-front)"
      />
      <path d="M2.5 9.3h19" stroke="rgba(255,255,255,.35)" strokeWidth=".6" />
      {glyph && size >= 20 && (
        <path d={glyphs[glyph]} fill="none" stroke="rgba(255,255,255,.92)" strokeWidth={1.25} strokeLinecap="round" strokeLinejoin="round" transform="translate(0 1.2)" />
      )}
    </svg>
  );
});

interface Props {
  item: FileItem;
  size: number;
  /** Show real thumbnails (icon / gallery views). */
  thumbnail?: boolean;
  glyph?: FolderGlyph;
}

/** Shell icon or thumbnail, with the AUREL folder for plain folders. */
export const FileIcon = memo(function FileIcon({ item, size, thumbnail, glyph }: Props) {
  const [failed, setFailed] = useState(false);
  const plainFolder = item.isDir && item.link !== 3;
  if (plainFolder && !failed) {
    return <FolderIcon size={size} glyph={glyph ?? (item.link ? "link" : undefined)} />;
  }
  const cat = categoryOf(item.ext, item.isDir);
  const useThumb = thumbnail && !failed && hasThumbnail(cat) && size >= 48;
  const src = useThumb ? previewUrl(item, size, "best") : iconUrl(item, size);
  return (
    <img
      className={useThumb ? "file-thumb" : "file-icon"}
      src={src}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      draggable={false}
      alt=""
      onError={() => setFailed(true)}
    />
  );
});
