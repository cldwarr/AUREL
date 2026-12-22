import { convertFileSrc } from "@tauri-apps/api/core";
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../ipc/api";
import { categoryOf, webPreviewable } from "../lib/filetypes";
import type { FileItem } from "../state/listing";
import { folderGlyphOf } from "../state/system";
import { useSettings } from "../state/settings";
import { useUi } from "../state/ui";
import { Segmented } from "./controls";
import { FileIcon, FolderIcon, previewUrl, useFolderColor } from "./FileIcon";

import { t } from "../i18n";
const Markdown = lazy(() => import("./Markdown").then((m) => ({ default: m.Markdown })));
const MAX_TEXT = 256 * 1024;
const textCache = new Map<string, { text: string; truncated: boolean; binary: boolean }>();

function TextPreview({ item, large, page }: { item: FileItem; large?: boolean; page?: boolean }) {
  const key = `${item.path}|${item.modified}|${large ? "l" : "s"}`;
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
  if (page)
    return (
      <Suspense fallback={<div className="pv-loading" />}>
        <Markdown text={data.text} truncated={data.truncated} path={item.path} large={large} />
      </Suspense>
    );
  return (
    <pre className={`pv-text${large ? " large" : ""}`}>
      {data.text}
      {data.truncated && <span className="pv-more">…</span>}
    </pre>
  );
}

/** Markdown is shown as a page, or as it is written. */
export const isMarkdown = (item: FileItem) => !item.isDir && /^(md|markdown|mdown|mkd)$/i.test(item.ext);

export function MarkdownSwitch() {
  const source = useSettings((s) => s.mdSource);
  return (
    <Segmented
      text
      label={t("Show Markdown as")}
      value={source ? "source" : "page"}
      onChange={(v) => useSettings.getState().set({ mdSource: v === "source" })}
      options={[
        { value: "page", label: t("Page"), title: t("As a page (Ctrl+U)") },
        { value: "source", label: t("Source"), title: t("As it is written (Ctrl+U)") },
      ]}
    />
  );
}

/** `bar`: whoever shows the preview has the switch in a bar of its own. */
function MarkdownPreview({ item, large, bar }: { item: FileItem; large?: boolean; bar?: boolean }) {
  const source = useSettings((s) => s.mdSource);
  return (
    <div className="pv-md-box">
      {!bar && <MarkdownSwitch />}
      <TextPreview item={item} large={large} page={!source} />
    </div>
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

/* ---------- native preview handlers (Office, mail, RTF, fonts, PDF …) ---------- */

const handlerCache = new Map<string, Promise<string>>();
/** Name of the Windows preview handler for the file type ("" = none), cached per extension. */
function handlerFor(item: FileItem): Promise<string> {
  const key = item.ext.toLowerCase();
  let p = handlerCache.get(key);
  if (!p) {
    p = api.previewHandler(item.path).catch(() => "");
    handlerCache.set(key, p);
  }
  return p;
}

/** Formats shown through their Windows preview handler even though they are text underneath. */
const NATIVE_FIRST = new Set(["rtf", "eml", "msg", "ics", "vcf", "contact", "xps", "oxps", "doc", "docx", "docm", "xls", "xlsx", "xlsm", "ppt", "pptx", "pptm", "odt", "ods", "odp", "vsd", "vsdx", "pub", "one"]);

/** Only one native preview per window: the most recent one owns the host window. */
let owner = 0;

function cssColor(name: string): number {
  const probe = document.createElement("div");
  probe.style.color = `var(${name})`;
  document.body.appendChild(probe);
  const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(probe).color);
  probe.remove();
  return m ? (+m[1] << 16) | (+m[2] << 8) | +m[3] : 0xffffff;
}

/** A Windows preview handler drawing into a native window placed over this element. HTML overlays
 *  (menus, dialogs, Quick Look) cannot be drawn above a native window, so it hides while they are open. */
function NativePreview({ item, fallback, overlay }: { item: FileItem; fallback: ReactNode; overlay?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const covered = useUi((s) => !!(s.menu || s.confirm || s.prompt || s.settingsOpen || s.batchRename || s.duplicates || s.transfersOpen || (!overlay && s.quickLook)));
  useEffect(() => {
    setFailed(false);
  }, [item.path]);
  useEffect(() => {
    if (covered || failed) return;
    const me = ++owner;
    let raf = 0;
    let last = "";
    let shown = false;
    const rect = () => {
      const r = ref.current!.getBoundingClientRect();
      const d = window.devicePixelRatio;
      return { x: Math.round(r.left * d), y: Math.round(r.top * d), w: Math.round(r.width * d), h: Math.round(r.height * d) };
    };
    // follow layout changes and the opening animation of Quick Look
    const tick = () => {
      if (owner !== me || !ref.current) return;
      const r = rect();
      const k = `${r.x},${r.y},${r.w},${r.h}`;
      if (k !== last && shown) void api.previewPlace(r);
      last = k;
      raf = requestAnimationFrame(tick);
    };
    const start = rect();
    last = `${start.x},${start.y},${start.w},${start.h}`;
    api
      .previewShow(item.path, start, cssColor("--content"), cssColor("--text"))
      .then(() => {
        shown = true;
        last = "";
      })
      .catch(() => owner === me && setFailed(true));
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      if (owner === me) {
        owner = 0;
        void api.previewHide();
      }
    };
  }, [item.path, covered, failed]);
  if (failed) return <>{fallback}</>;
  return <div ref={ref} className="pv-native" />;
}

/** Uses the Windows preview handler when one is registered, the Shell thumbnail otherwise. */
function HandlerPreview({ item, large, otherwise }: { item: FileItem; large?: boolean; otherwise?: ReactNode }) {
  const [handler, setHandler] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setHandler(null);
    void handlerFor(item).then((h) => alive && setHandler(h));
    return () => {
      alive = false;
    };
  }, [item.path, item.ext]);
  const fallback = otherwise ?? <ShellPreview item={item} size={large ? 512 : 320} />;
  if (handler === null) return <div className="pv-loading" />;
  if (!handler) return fallback;
  return <NativePreview item={item} fallback={fallback} overlay={large} />;
}

/** Renders the richest preview available for an item: native web formats, text, or the Shell thumbnail. */
export function Preview({ item, large, autoplay, bar }: { item: FileItem; large?: boolean; autoplay?: boolean; bar?: boolean }) {
  if (item.isDir) {
    return <FolderPreview path={item.path} size={large ? 220 : 128} />;
  }
  if (isMarkdown(item)) return <MarkdownPreview item={item} large={large} bar={bar} />;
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
      return large ? <iframe key={item.path} className="pv-pdf" src={src} title={item.name} /> : <HandlerPreview item={item} />;
  }
  const cat = categoryOf(item.ext, false);
  const ext = item.ext.toLowerCase();
  // markup formats whose raw text is not what the user wants to see
  if ((cat === "text" || cat === "code") && !NATIVE_FIRST.has(ext)) return <TextPreview item={item} large={large} />;
  if (cat === "other" && item.size < 2 * 1024 * 1024 && !NATIVE_FIRST.has(ext)) return <HandlerPreview item={item} large={large} otherwise={<TextPreview item={item} large={large} />} />;
  return <HandlerPreview item={item} large={large} />;
}
