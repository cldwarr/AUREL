//! Native preview handlers hosted over the web view (see `aurel_win::preview`). The handler
//! window lives on the main thread; these commands hop there and wait for the result.

use aurel_fs::{FsError, FsResult};
use std::path::PathBuf;
use tauri::WebviewWindow;

fn hwnd(window: &WebviewWindow) -> Option<aurel_win::HWND> {
    window.hwnd().ok().map(|h| aurel_win::hwnd_from_raw(h.0 as isize))
}

fn on_main<R: Send + 'static>(window: &WebviewWindow, f: impl FnOnce() -> R + Send + 'static) -> Option<R> {
    let (tx, rx) = std::sync::mpsc::channel();
    window
        .run_on_main_thread(move || {
            let _ = tx.send(f());
        })
        .ok()?;
    rx.recv().ok()
}

#[derive(serde::Deserialize, Clone, Copy)]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

impl From<Rect> for aurel_win::preview_rect::RECT {
    fn from(r: Rect) -> Self {
        aurel_win::preview_rect::RECT { left: r.x, top: r.y, right: r.x + r.w.max(1), bottom: r.y + r.h.max(1) }
    }
}

/// Name of the preview handler registered for the file type ("" = none).
#[tauri::command]
pub async fn preview_handler(path: String) -> String {
    tauri::async_runtime::spawn_blocking(move || aurel_win::preview::handler_for(&PathBuf::from(path)).map(|g| {
        let n = aurel_win::preview::handler_name(&g);
        if n.is_empty() { "Preview handler".to_string() } else { n }
    }).unwrap_or_default())
    .await
    .unwrap_or_default()
}

/// Shows the file in the window's native preview area. Colours are 0xRRGGBB.
#[tauri::command]
pub async fn preview_show(window: WebviewWindow, path: String, rect: Rect, background: u32, text: u32) -> FsResult<()> {
    let Some(h) = hwnd(&window) else { return Ok(()) };
    let raw = h.0 as isize;
    let w = window.clone();
    tauri::async_runtime::spawn_blocking(move || {
        on_main(&w, move || aurel_win::preview::show(aurel_win::hwnd_from_raw(raw), &PathBuf::from(path), rect.into(), background, text))
            .unwrap_or_else(|| Err(FsError::new(aurel_fs::ErrorKind::Io, "The window is closing.")))
    })
    .await
    .unwrap_or(Ok(()))
}

#[tauri::command]
pub fn preview_place(window: WebviewWindow, rect: Rect) {
    if let Some(h) = hwnd(&window) {
        let raw = h.0 as isize;
        let _ = window.run_on_main_thread(move || aurel_win::preview::place(aurel_win::hwnd_from_raw(raw), rect.into()));
    }
}

#[tauri::command]
pub fn preview_hide(window: WebviewWindow) {
    if let Some(h) = hwnd(&window) {
        let raw = h.0 as isize;
        let _ = window.run_on_main_thread(move || aurel_win::preview::hide(aurel_win::hwnd_from_raw(raw)));
    }
}
