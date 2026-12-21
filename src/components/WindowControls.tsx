import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect, useState } from "react";
import { win } from "../actions";

import { t } from "../i18n";
/** Windows-style caption buttons, drawn to match the system's 10px glyph geometry. */
export function WindowControls() {
  const [max, setMax] = useState(false);
  useEffect(() => {
    const w = getCurrentWindow();
    void w.isMaximized().then(setMax);
    const un = w.onResized(() => void w.isMaximized().then(setMax));
    return () => void un.then((f) => f());
  }, []);
  return (
    <div className="caption">
      <button className="cap-btn" onClick={() => void win.minimize()} aria-label={t("Minimize")} tabIndex={-1}>
        <svg width="10" height="10" viewBox="0 0 10 10">
          <path d="M0 5h10" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
      <button className="cap-btn" onClick={() => void win.toggleMaximize()} aria-label={max ? t("Restore") : t("Maximize")} tabIndex={-1}>
        {max ? (
          <svg width="10" height="10" viewBox="0 0 10 10">
            <path d="M2.5 2.5V1.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1M1.5 2.5h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z" fill="none" stroke="currentColor" strokeWidth="1" />
          </svg>
        ) : (
          <svg width="10" height="10" viewBox="0 0 10 10">
            <rect x=".5" y=".5" width="9" height="9" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1" />
          </svg>
        )}
      </button>
      <button className="cap-btn close" onClick={() => void win.close()} aria-label={t("Close")} tabIndex={-1}>
        <svg width="10" height="10" viewBox="0 0 10 10">
          <path d="M.7.7l8.6 8.6M9.3.7L.7 9.3" stroke="currentColor" strokeWidth="1.05" />
        </svg>
      </button>
    </div>
  );
}
