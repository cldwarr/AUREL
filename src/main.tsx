import { getCurrentWindow } from "@tauri-apps/api/window";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { isLiquid, loadGlassKit } from "./components/liquid/Glass";
import { api } from "./ipc/api";
import { installKeyboard } from "./keyboard";
import { useSystem } from "./state/system";
import { currentPath, ws } from "./state/workspace";
import "./styles/tokens.css";
import "./styles/themes.css";
import "./styles/base.css";
import "./styles/app.css";
import "./styles/views.css";
import "./styles/overlays.css";
import "./styles/liquid.css";

async function boot() {
  // the glass kit loads beside the system info, so the first frame can already use it
  const kit = isLiquid() ? loadGlassKit() : undefined;
  // Appearance first so the first frame already has the right theme.
  const sysInit = useSystem.getState().init();
  await sysInit.catch((e) => console.error("system init failed", e));
  await kit;
  const home = useSystem.getState().known.home ?? "C:\\";
  const explicit = new URLSearchParams(location.search).get("path");
  const s = ws();
  const missing = [...s.panes.left.tabs, ...s.panes.right.tabs].some((t) => !currentPath(t));
  if (explicit) s.init(explicit);
  else if (missing) s.init(home);

  installKeyboard();
  // the native context menu of the WebView is never shown
  window.addEventListener("contextmenu", (e) => e.preventDefault());
  // middle-click autoscroll and Ctrl+wheel zoom are browser behaviours, not ours
  window.addEventListener("mousedown", (e) => e.button === 1 && e.preventDefault());
  window.addEventListener("wheel", (e) => e.ctrlKey && e.preventDefault(), { passive: false });

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  requestAnimationFrame(() => void api.appReady(getCurrentWindow().label));
}

void boot();
