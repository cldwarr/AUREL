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
