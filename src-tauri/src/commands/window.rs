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
        let app = window.app_handle().clone();
        let label = window.label().to_owned();
        let root = h.0 as isize;
        // Secondary windows can be created from an async command. OLE registration
        // must run on the same STA as WebView2.
        let _ = window.run_on_main_thread(move || {
            use tauri::{Emitter, Listener};
            use aurel_win::incoming;
            aurel_win::incoming::install(aurel_win::hwnd_from_raw(root), move |drag| {
                if drag.kind != "resolve" {
                    let _ = app.emit_to(&label, "file-drag", (&drag, ""));
                    return None;
                }
                static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
                let event = format!("drop-folder-{}", NEXT.fetch_add(1, Ordering::Relaxed));
                let mut listener = None;
                let path = incoming::resolve(2000, |reply| {
                    listener = Some(app.once(event.clone(), move |e| {
                        reply.send(serde_json::from_str(e.payload()).ok());
                    }));
                    let _ = app.emit_to(&label, "file-drag", (&drag, &event));
                });
                if let Some(id) = listener { app.unlisten(id); }
                let dest = path?;
                if let Some(id) = dest.strip_prefix("::shell:") {
                    if drag.paths.is_empty() { return Some(id.to_owned()); }
                    return match aurel_win::namespace::transfer(&drag.paths, id, false, Some(aurel_win::hwnd_from_raw(root))) {
                        Ok(true) => Some(dest),
                        Ok(false) => None,
                        Err(err) => {
                            let _ = app.emit_to(&label, "file-drag", (incoming::Drag {
                                kind: "error", paths: vec![err.message], ..drag
                            }, ""));
                            None
                        }
                    };
                }
                if drag.paths.is_empty() { return Some(dest); }
                // A temporary HDROP is valid only until IDropTarget::Drop returns.
                // Keep pumping messages for progress, cancellation and conflicts.
                incoming::resolve(u32::MAX, |reply| {
                    super::transfer::submit(app.clone(), &app.state::<AppState>(),
                        aurel_transfer::OpKind::Copy, drag.paths, dest.clone(),
                        move |ok| reply.send(ok.then_some(dest)));
                })
            });
        });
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

/// Where a window made from a dragged tab goes: the point of the window (CSS pixels) that lies under the cursor, and its size.
#[derive(serde::Deserialize)]
pub struct Grab {
    x: f64,
    y: f64,
    width: Option<f64>,
    height: Option<f64>,
}

/// The window position that puts `grab` under the cursor.
fn position_at_cursor(app: &AppHandle, grab: &Grab) -> tauri::PhysicalPosition<i32> {
    let (cx, cy) = aurel_win::ghost::cursor();
    let scale = app.monitor_from_point(cx as f64, cy as f64).ok().flatten().map_or(1.0, |m| m.scale_factor());
    tauri::PhysicalPosition::new(cx - (grab.x * scale) as i32, cy - (grab.y * scale) as i32)
}

/// Opens an independent AUREL window, optionally at `path`, or for a dragged tab: `tab` is the key
/// under which the page finds it, `grab` places the window under the cursor.
#[tauri::command]
pub async fn new_window(app: AppHandle, state: State<'_, AppState>, path: Option<String>, tab: Option<String>, grab: Option<Grab>) -> Result<(), String> {
    let n = state.window_seq.fetch_add(1, Ordering::SeqCst) + 1;
    let encode = |s: &str| percent_encoding::utf8_percent_encode(s, percent_encoding::NON_ALPHANUMERIC).to_string();
    let url = match (path, tab) {
        (_, Some(t)) => format!("index.html?tab={}", encode(&t)),
        (Some(p), _) => format!("index.html?path={}", encode(&p)),
        _ => "index.html".to_string(),
    };
    // read before the window is built: the cursor moves on meanwhile
    let position = grab.as_ref().map(|g| position_at_cursor(&app, g));
    let width = grab.as_ref().and_then(|g| g.width).unwrap_or(1180.0).clamp(720.0, 8000.0);
    let height = grab.as_ref().and_then(|g| g.height).unwrap_or(760.0).clamp(460.0, 8000.0);
    let w = WebviewWindowBuilder::new(&app, format!("aurel-{n}"), WebviewUrl::App(url.into()))
        .title("AUREL")
        .inner_size(width, height)
        .min_inner_size(720.0, 460.0)
        .decorations(false)
        .transparent(true)
        .shadow(true)
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;
    if let Some(p) = position {
        let _ = w.set_position(p);
    }
    prepare_window(&w);
    Ok(())
}

/* ---------------- dragging a tab between windows ---------------- */

/// Shows the picture of the dragged tab at the cursor. The body is raw RGBA; the headers give its
/// size and the point of it that sits under the cursor.
#[tauri::command]
pub fn tab_ghost_show(request: tauri::ipc::Request<'_>) -> bool {
    let n = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).and_then(|v| v.parse::<i32>().ok()).unwrap_or(0);
    match request.body() {
        tauri::ipc::InvokeBody::Raw(rgba) => aurel_win::ghost::show(rgba, n("w"), n("h"), n("x"), n("y")),
        _ => false,
    }
}

#[tauri::command]
pub fn tab_ghost_hide() {
    aurel_win::ghost::hide();
}

#[derive(serde::Serialize)]
pub struct Over {
    label: String,
    x: f64,
    y: f64,
}

/// Moves the picture to the cursor and tells which AUREL window is under it, with the cursor in that window's CSS pixels.
#[tauri::command]
pub fn tab_drag_over(app: AppHandle) -> Option<Over> {
    aurel_win::ghost::follow();
    let under = aurel_win::ghost::window_under_cursor()?;
    let (cx, cy) = aurel_win::ghost::cursor();
    let (label, w) = app.webview_windows().into_iter().find(|(_, w)| w.hwnd().is_ok_and(|h| h.0 as isize == under))?;
    let origin = w.inner_position().ok()?;
    let scale = w.scale_factor().ok()?;
    Some(Over { label, x: (cx - origin.x) as f64 / scale, y: (cy - origin.y) as f64 / scale })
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

/* ---------------- quick open from any program ---------------- */

/// The window used last: the one a system-wide shortcut brings back.
static LAST: parking_lot::Mutex<Option<String>> = parking_lot::Mutex::new(None);

pub fn note_focus(label: &str) {
    *LAST.lock() = Some(label.to_string());
}

/// The key combination that is registered now.
static GLOBAL_KEY: parking_lot::Mutex<Option<String>> = parking_lot::Mutex::new(None);

/// Registers the combination that opens Quick open while another program is in front, in place of the one
/// before; `None` only removes that. Every window calls this with the same setting, so a repeat is no work.
#[tauri::command]
pub fn set_global_key(app: AppHandle, combo: Option<String>) -> Result<(), String> {
    use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
    let mut now = GLOBAL_KEY.lock();
    if *now == combo {
        return Ok(());
    }
    if let Some(old) = now.take().and_then(|k| k.parse::<Shortcut>().ok()) {
        let _ = app.global_shortcut().unregister(old);
    }
    let Some(key) = combo else { return Ok(()) };
    let shortcut = key.parse::<Shortcut>().map_err(|e| e.to_string())?;
    app.global_shortcut()
        .on_shortcut(shortcut, |app, _, event| {
            if event.state == ShortcutState::Pressed {
                quick_open(app);
            }
        })
        .map_err(|e| e.to_string())?;
    *now = Some(key);
    Ok(())
}

fn quick_open(app: &AppHandle) {
    use tauri::Emitter;
    let windows = app.webview_windows();
    let last = LAST.lock().clone();
    let Some(w) = last.and_then(|l| windows.get(&l)).or_else(|| windows.get("main")).or_else(|| windows.values().next()) else { return };
    let was_in_front = w.is_focused().unwrap_or(false);
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
    let _ = app.emit_to(w.label(), "quick-open", was_in_front);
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
