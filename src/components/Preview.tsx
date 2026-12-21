import { convertFileSrc } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { api } from "../ipc/api";
import { categoryOf, webPreviewable } from "../lib/filetypes";
import type { FileItem } from "../state/listing";
import { folderGlyphOf } from "../state/system";
import { FileIcon, FolderIcon, previewUrl, useFolderColor } from "./FileIcon";

const MAX_TEXT = 256 * 1024;
const textCache = new Map<string, { text: string; truncated: boolean; binary: boolean }>();

function TextPreview({ item, large }: { item: FileItem; large?: boolean }) {
  const key = `${item.path}|${item.modified}`;
  const [data, setData] = useState(textCache.get(key) ?? null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    let alive = true;
    const cached = textCache.get(key);
    if (cached) return setData(cached);
    setData(null);
    setErr(false);
    api
      .previewText(item.path, large ? MAX_TEXT : 32 * 1024)
      .then((d) => {
        if (textCache.size > 64) textCache.clear();
        textCache.set(key, d);
        if (alive) setData(d);
      })
      .catch(() => alive && setErr(true));
    return () => {
      alive = false;
    };
  }, [key, item.path, large]);
  if (err) return <ShellPreview item={item} />;
  if (!data) return <div className="pv-loading" />;
  if (data.binary) return <ShellPreview item={item} />;
  return (
    <pre className={`pv-text${large ? " large" : ""}`}>
      {data.text}
      {data.truncated && <span className="pv-more">…</span>}
    </pre>
  );
}

function ShellPreview({ item, size = 256 }: { item: FileItem; size?: number }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <FileIcon item={item} size={Math.min(size, 128)} />;
  return <img className="pv-shell" src={previewUrl(item, size, "best")} onError={() => setFailed(true)} draggable={false} alt="" />;
}

function FolderPreview({ path, size }: { path: string; size: number }) {
  const color = useFolderColor(path);
  return (
    <div className="pv-folder">
      <FolderIcon size={size} glyph={folderGlyphOf(path)} color={color} />
    </div>
  );
}

/** Renders the richest preview available for an item: native web formats, text, or the Shell thumbnail. */
export function Preview({ item, large, autoplay }: { item: FileItem; large?: boolean; autoplay?: boolean }) {
  if (item.isDir) {
    return <FolderPreview path={item.path} size={large ? 220 : 128} />;
  }
  const web = webPreviewable(item.ext);
  const src = web ? convertFileSrc(item.path) : "";
  switch (web) {
    case "image":
      return <img key={item.path} className="pv-image" src={src} draggable={false} alt="" />;
    case "video":
      return <video key={item.path} className="pv-video" src={src} controls autoPlay={autoplay} muted={!autoplay} />;
    case "audio":
      return (
        <div className="pv-audio">
          <ShellPreview item={item} size={large ? 320 : 200} />
          <audio key={item.path} src={src} controls autoPlay={autoplay} />
        </div>
      );
    case "pdf":
      return large ? <iframe key={item.path} className="pv-pdf" src={src} title={item.name} /> : <ShellPreview item={item} size={320} />;
  }
  const cat = categoryOf(item.ext, false);
  if (cat === "text" || cat === "code" || (cat === "other" && item.size < 2 * 1024 * 1024)) return <TextPreview item={item} large={large} />;
  return <ShellPreview item={item} size={large ? 512 : 320} />;
}
