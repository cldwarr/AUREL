/** Internal drag & drop payload (files dragged inside AUREL: between views, panes, tabs, sidebar). */
export const DRAG_MIME = "application/x-aurel-files";

export interface DragPayload {
  paths: string[];
  sourceDir: string;
}

export function writeDrag(dt: DataTransfer, payload: DragPayload, ghostLabel: string) {
  dt.setData(DRAG_MIME, JSON.stringify(payload));
  dt.setData("text/plain", payload.paths.join("\r\n"));
  dt.effectAllowed = "copyMove";
  const ghost = document.createElement("div");
  ghost.className = "drag-ghost";
  ghost.textContent = ghostLabel;
  document.body.appendChild(ghost);
  dt.setDragImage(ghost, 14, 14);
  window.setTimeout(() => ghost.remove(), 0);
}

export function readDrag(dt: DataTransfer): DragPayload | null {
  const raw = dt.getData(DRAG_MIME);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as DragPayload;
  } catch {
    return null;
  }
}
