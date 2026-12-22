/**
 * A Markdown file as a page: headings, lists, tables, task lists, code, pictures beside the file.
 * Loaded the first time a .md file is previewed.
 *
 * The file is somebody else's text. HTML in it goes through an allow-list (rehype-sanitize), pictures
 * from the web are not fetched (opening a file must not tell anyone about it), web links open in the
 * browser only on a click, and a link to a file shows that file instead of starting it.
 */
import { convertFileSrc } from "@tauri-apps/api/core";
import { memo, useMemo, useRef } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { showInFolder } from "../actions";
import { api } from "../ipc/api";
import { parent } from "../lib/path";
import { reportError, ui } from "../state/ui";

import { t } from "../i18n";

const isWeb = (url: string) => /^(https?|mailto):/i.test(url);

/** A link or picture address of the file as a path on the disk; null when it is something else. */
function localPath(dir: string, url: string): string | null {
  if (!url || /^[a-z][\w+.-]+:/i.test(url) || url.startsWith("//") || url.startsWith("#")) return null;
  let rel = url.replace(/[?#].*$/, "");
  try {
    rel = decodeURIComponent(rel);
  } catch {
    /* a stray % in a name */
  }
  rel = rel.replaceAll("/", "\\");
  if (/^[a-z]:/i.test(rel)) return rel;
  // "/" is the root of the project; the folder of the file is the best guess for it
  const out = dir.replace(/\\+$/, "").split("\\");
  for (const part of rel.split("\\")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (out.length > 1) out.pop();
    } else out.push(part);
  }
  return out.join("\\");
}

/** The way GitHub makes an anchor out of a heading. */
const slug = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");

/** The header some tools write (--- key: value ---) as a block of code, not as a line and a heading. */
const withHeader = (text: string) => text.replace(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(\r?\n|$)/, (_, yaml: string) => `\`\`\`yaml\n${yaml}\n\`\`\`\n`);

export const Markdown = memo(function Markdown({ text, path, truncated, large }: { text: string; path: string; truncated: boolean; large?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const dir = parent(path) ?? "";
  const components = useMemo<Components>(
    () => ({
      a: ({ href = "", children, title }) => (
        <a
          href={href}
          title={title ?? (isWeb(href) ? href : undefined)}
          draggable={false}
          onClick={(e) => {
            e.preventDefault();
            if (href.startsWith("#")) {
              const want = slug(decodeURIComponent(href.slice(1)).replace(/^user-content-/, ""));
              const at = [...(box.current?.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6,[id]") ?? [])].find((h) => slug(h.id.replace(/^user-content-/, "")) === want || slug(h.textContent ?? "") === want);
              return at?.scrollIntoView({ behavior: "smooth", block: "start" });
            }
            if (isWeb(href)) return void api.openUrl(href).catch((err) => reportError(err));
            const file = localPath(dir, href);
            if (!file) return;
            ui().set({ quickLook: false });
            void showInFolder(file);
          }}
        >
          {children}
        </a>
      ),
      img: ({ src, alt, title, width, height }) => {
        const file = typeof src === "string" ? localPath(dir, src) : null;
        if (!file)
          return (
            <span className="md-no-img" title={t("Pictures from the web are not loaded")}>
              {alt || t("Picture")}
            </span>
          );
        return <img src={convertFileSrc(file)} alt={alt ?? ""} title={title} width={width} height={height} draggable={false} />;
      },
    }),
    [dir],
  );
  const page = useMemo(
    () => (
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeRaw, rehypeSanitize]} components={components}>
        {withHeader(text)}
      </ReactMarkdown>
    ),
    [text, components],
  );
  return (
    <div className={`pv-md${large ? " large" : ""}`} ref={box}>
      <article className="md">
        {page}
        {truncated && <p className="pv-more">…</p>}
      </article>
    </div>
  );
});
