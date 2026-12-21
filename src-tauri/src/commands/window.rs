use crate::state::AppState;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Manager, State, WebviewUrl, WebviewWindowBuilder};

/// Applies Mica (Windows 11) to a window and installs the shell-menu message hook.
pub fn prepare_window(window: &tauri::WebviewWindow) {
    use tauri::window::{Effect, EffectState, EffectsBuilder};
    let appearance = aurel_win::theme::appearance();
    if appearance.transparency {
        let effect = if appearance.mica { Effect::Mica } else { Effect::Acrylic };
        let _ = window.set_effects(EffectsBuilder::new().effect(effect).state(EffectState::FollowsWindowActiveState).build());
    }
    if let Ok(h) = window.hwnd() {
        aurel_win::menu::install(aurel_win::hwnd_from_raw(h.0 as isize));
    }
}

/// Switches the window's backdrop material: "acrylic" (see-through blur of what is behind the window),
/// "mica" (wallpaper tint, Windows 11) or "none" (solid). Returns false when Windows transparency is off.
#[tauri::command]
pub fn set_backdrop(window: tauri::WebviewWindow, kind: String) -> bool {
    use tauri::window::{Effect, EffectState, EffectsBuilder};
    let appearance = aurel_win::theme::appearance();
    let effect = match kind.as_str() {
        "acrylic" => Some(Effect::Acrylic),
        "mica" if appearance.mica => Some(Effect::Mica),
        "mica" => Some(Effect::Acrylic),
        _ => None,
    };
    match effect {
        Some(e) if appearance.transparency => window
            .set_effects(EffectsBuilder::new().effect(e).state(EffectState::FollowsWindowActiveState).build())
            .is_ok(),
        _ => {
            let _ = window.set_effects(None);
            false
        }
    }
}

/// Opens an independent AUREL window, optionally at `path`.
#[tauri::command]
pub async fn new_window(app: AppHandle, state: State<'_, AppState>, path: Option<String>) -> Result<(), String> {
    let n = state.window_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let url = match path {
        Some(p) => format!("index.html?path={}", percent_encoding::utf8_percent_encode(&p, percent_encoding::NON_ALPHANUMERIC)),
        None => "index.html".to_string(),
    };
    let w = WebviewWindowBuilder::new(&app, format!("aurel-{n}"), WebviewUrl::App(url.into()))
        .title("AUREL")
        .inner_size(1180.0, 760.0)
        .min_inner_size(720.0, 460.0)
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;
    prepare_window(&w);
    Ok(())
}

#[tauri::command]
pub fn app_ready(app: AppHandle, label: String) {
    if let Some(w) = app.get_webview_window(&label) {
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// Bytes used by the on-disk thumbnail cache.
#[tauri::command]
pub fn thumb_cache_size(state: tauri::State<'_, crate::state::AppState>) -> u64 {
    state.disk.size()
}

/// Deletes the on-disk thumbnail cache; resolves to the bytes freed.
#[tauri::command]
pub async fn thumb_cache_clear(state: tauri::State<'_, crate::state::AppState>) -> Result<u64, ()> {
    let disk = state.disk.clone();
    Ok(tauri::async_runtime::spawn_blocking(move || disk.clear()).await.unwrap_or(0))
}

/* ---------------- command line & Explorer integration ---------------- */

static STARTUP: parking_lot::Mutex<Option<Vec<String>>> = parking_lot::Mutex::new(None);

/// Paths given on the command line (`aurel.exe "D:\Photos"`), made absolute against `cwd`.
pub fn paths_from_args(args: &[String], cwd: &std::path::Path) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with("--") && !a.is_empty())
        .map(|a| {
            let p = std::path::Path::new(a.trim_matches('"'));
            let abs = if p.is_absolute() || a.starts_with(r"\\") { p.to_path_buf() } else { cwd.join(p) };
            aurel_fs::path::display_string(&abs)
        })
        .collect()
}

pub fn set_startup_paths(paths: Vec<String>) {
    *STARTUP.lock() = Some(paths);
}

/// The paths AUREL was started with; handed out once (to the first window that asks).
#[tauri::command]
pub fn startup_paths() -> Vec<String> {
    STARTUP.lock().take().unwrap_or_default()
}

/// A second `aurel.exe` was started: hand its paths to the focused (or main) window.
pub fn second_instance(app: &AppHandle, args: Vec<String>, cwd: String) {
    use tauri::Emitter;
    let paths = paths_from_args(&args, std::path::Path::new(&cwd));
    let windows = app.webview_windows();
    let target = windows.values().find(|w| w.is_focused().unwrap_or(false)).or_else(|| windows.get("main")).or_else(|| windows.values().next());
    if let Some(w) = target {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        let _ = app.emit_to(w.label(), "open-paths", paths);
    }
}

#[tauri::command]
pub fn default_manager_status() -> bool {
    aurel_win::integration::is_default_manager()
}

#[tauri::command]
pub fn set_default_manager(enabled: bool, label: String) -> Result<bool, String> {
    if enabled {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        aurel_win::integration::set_default_manager(&exe.to_string_lossy(), &label).map_err(|e| e.message())?;
    } else {
        aurel_win::integration::unset_default_manager();
    }
    Ok(aurel_win::integration::is_default_manager())
}

#[tauri::command]
pub fn set_menu_theme(mode: String) {
    aurel_win::integration::set_menu_theme(&mode);
}
