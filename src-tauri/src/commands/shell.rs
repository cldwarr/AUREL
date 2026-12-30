use crate::commands::fs::blocking;
use crate::state::AppState;
use aurel_fs::{ErrorKind, FsError, FsResult};
use aurel_win::menu::{ExtraItem, MenuOutcome};
use aurel_win::{clipboard, places, recycle, shell, theme, HWND};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, Window};

pub(crate) fn hwnd_of(window: &Window) -> Option<HWND> {
    window.hwnd().ok().map(|h| aurel_win::hwnd_from_raw(h.0 as isize))
}

/// Runs `f` on the shell STA pool without blocking the async runtime.
async fn on_shell<T: Send + 'static>(app: &AppHandle, f: impl FnOnce() -> FsResult<T> + Send + 'static) -> FsResult<T> {
    let app = app.clone();
    blocking(move || app.state::<AppState>().shell.run(f)).await
}

fn paths(v: Vec<String>) -> Vec<PathBuf> {
    v.into_iter().map(PathBuf::from).collect()
}

#[tauri::command]
pub async fn known_folders() -> Vec<places::KnownFolder> {
    places::known_folders()
}

#[tauri::command]
pub async fn drives() -> FsResult<Vec<places::Drive>> {
    blocking(|| Ok(places::drives())).await
}

#[tauri::command]
pub fn appearance() -> theme::SystemAppearance {
    theme::appearance()
}

#[tauri::command]
pub async fn recycle(app: AppHandle, window: Window, items: Vec<String>) -> FsResult<()> {
    let owner = hwnd_of(&window).map(|h| h.0 as isize);
    on_shell(&app, move || recycle::recycle(&paths(items), owner.map(aurel_win::hwnd_from_raw))).await
}

#[tauri::command]
pub async fn recycle_list(app: AppHandle) -> FsResult<Vec<recycle::RecycledItem>> {
    on_shell(&app, recycle::list).await
}

#[tauri::command]
pub async fn recycle_restore(app: AppHandle, ids: Vec<String>) -> FsResult<()> {
    on_shell(&app, move || recycle::restore(&ids, None)).await
}

#[tauri::command]
pub async fn recycle_purge(app: AppHandle, ids: Vec<String>) -> FsResult<()> {
    on_shell(&app, move || recycle::purge(&ids, None)).await
}

#[tauri::command]
pub async fn recycle_empty(app: AppHandle) -> FsResult<()> {
    on_shell(&app, || recycle::empty(None)).await
}

#[tauri::command]
pub async fn recycle_info(app: AppHandle) -> FsResult<recycle::BinInfo> {
    on_shell(&app, || Ok(recycle::info())).await
}

#[tauri::command]
pub async fn clipboard_set(app: AppHandle, items: Vec<String>, cut: bool, virtual_items: bool) -> FsResult<()> {
    if virtual_items {
        return on_ui(&app, move || clipboard::set_virtual(items, cut)).await;
    }
    on_shell(&app, move || clipboard::set_files(&paths(items), cut, None)).await
}

#[tauri::command]
pub async fn clipboard_get(app: AppHandle) -> FsResult<Option<clipboard::ClipboardFiles>> {
    if let Some(files) = on_shell(&app, || clipboard::get_files(None)).await? {
        if !files.paths.is_empty() { return Ok(Some(files)); }
    }
    on_ui(&app, clipboard::read_virtual).await
}

// Delayed clipboard rendering needs a persistent OLE STA with a message loop.
async fn on_ui<T: Send + 'static>(app: &AppHandle, work: impl FnOnce() -> FsResult<T> + Send + 'static) -> FsResult<T> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || { let _ = tx.send(work()); })
        .map_err(|e| FsError::new(ErrorKind::Shell, e.to_string()))?;
    rx.await.unwrap_or_else(|_| Err(FsError::new(ErrorKind::Shell, "UI thread unavailable")))
}

#[tauri::command]
pub async fn clipboard_paste_virtual(app: AppHandle, dest: String, sequence: u32) -> FsResult<bool> {
    on_ui(&app, move || aurel_win::incoming::paste_virtual(&dest, sequence)).await
}

#[tauri::command]
pub async fn clipboard_clear_cut(app: AppHandle, sequence: u32) -> FsResult<bool> {
    use tauri::Emitter;
    let cleared = on_shell(&app, move || clipboard::clear_cut(sequence)).await?;
    if cleared { let _ = app.emit("cut-cleared", sequence); }
    Ok(cleared)
}

#[tauri::command]
pub async fn clipboard_text(app: AppHandle, text: String) -> FsResult<()> {
    on_shell(&app, move || clipboard::set_text(&text, None)).await
}

#[tauri::command]
pub async fn open_path(app: AppHandle, path: String) -> FsResult<()> {
    on_shell(&app, move || {
        let p = PathBuf::from(path);
        shell::open(&p, None)?;
        // Explorer records opened files in Recent items (only kept when Windows tracks them)
        if p.is_file() {
            aurel_win::recent::add(&p);
        }
        Ok(())
    })
    .await
}

/// Opens an address in the default browser or mail program. Only http, https and mailto: the text comes from
/// files, and anything else given to the shell could start a program.
#[tauri::command]
pub async fn open_url(app: AppHandle, url: String) -> FsResult<()> {
    if !is_web_address(&url) {
        return Err(aurel_fs::FsError::new(aurel_fs::ErrorKind::Unsupported, "Only web and mail addresses can be opened."));
    }
    on_shell(&app, move || shell::open_url(&url)).await
}

fn is_web_address(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    (["http://", "https://", "mailto:"].iter().any(|s| lower.len() > s.len() && lower.starts_with(s))) && !url.chars().any(|c| c.is_control() || c == '"' || c == '\\')
}

/// Files and folders Windows lists under Recent items, newest first.
#[tauri::command]
pub async fn recent_items(app: AppHandle, limit: usize) -> FsResult<Vec<aurel_win::recent::RecentItem>> {
    on_shell(&app, move || Ok(aurel_win::recent::list(limit.clamp(1, 500)))).await
}

#[tauri::command]
pub async fn open_with(app: AppHandle, window: Window, path: String) -> FsResult<()> {
    let owner = hwnd_of(&window).map(|h| h.0 as isize);
    on_shell(&app, move || shell::open_with(&PathBuf::from(path), owner.map(aurel_win::hwnd_from_raw))).await
}

#[tauri::command]
pub async fn run_as_admin(app: AppHandle, path: String) -> FsResult<()> {
    on_shell(&app, move || shell::run_as_admin(&PathBuf::from(path), None)).await
}

#[tauri::command]
pub async fn open_in_explorer(path: String) -> FsResult<()> {
    shell::open_in_explorer(&PathBuf::from(path))
}

/// Native Properties sheet. Runs on the UI thread: the sheet lives on its own thread
/// inside our process and must outlive the calling worker.
#[tauri::command]
pub async fn properties(app: AppHandle, window: Window, path: String) -> FsResult<()> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let w = window.clone();
    app.run_on_main_thread(move || {
        let _ = tx.send(shell::properties(&PathBuf::from(path), hwnd_of(&w)));
    })
    .map_err(|e| FsError::new(ErrorKind::Shell, e.to_string()))?;
    rx.await.unwrap_or_else(|_| Err(FsError::new(ErrorKind::Shell, "UI thread unavailable")))
}

/// Retries an operation that failed with "Access denied" through Windows' elevated copy engine.
#[tauri::command]
pub async fn elevated_op(app: AppHandle, window: Window, op: shell::ElevatedOp, paths: Vec<String>, dest: Option<String>, name: Option<String>) -> FsResult<()> {
    let owner = hwnd_of(&window).map(|h| h.0 as isize);
    on_shell(&app, move || {
        shell::elevated(op, &self::paths(paths), dest.as_deref().map(std::path::Path::new), name.as_deref(), owner.map(aurel_win::hwnd_from_raw))
    })
    .await
}

/// One Properties sheet for several items.
#[tauri::command]
pub async fn properties_multi(app: AppHandle, paths: Vec<String>) -> FsResult<()> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let _ = tx.send(shell::properties_multi(&self::paths(paths)));
    })
    .map_err(|e| FsError::new(ErrorKind::Shell, e.to_string()))?;
    rx.await.unwrap_or_else(|_| Err(FsError::new(ErrorKind::Shell, "UI thread unavailable")))
}

/// Where a shortcut points (read without searching for moved targets).
#[tauri::command]
pub async fn read_link(app: AppHandle, path: String) -> FsResult<shell::LinkTarget> {
    on_shell(&app, move || shell::read_link(&PathBuf::from(path))).await
}

/// Drags files out of AUREL with a real Shell data object (to Explorer, the desktop, other apps).
/// Runs the modal OLE drag loop on the UI thread; resolves when the user drops or cancels.
#[tauri::command]
pub async fn start_drag(app: AppHandle, window: Window, paths: Vec<String>) -> FsResult<aurel_win::dragdrop::DragOutcome> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let w = window.clone();
    app.run_on_main_thread(move || {
        let res = match hwnd_of(&w) {
            Some(h) => aurel_win::dragdrop::drag_out(h, &self::paths(paths)),
            None => Err(FsError::new(ErrorKind::Shell, "No window handle")),
        };
        let _ = tx.send(res);
    })
    .map_err(|e| FsError::new(ErrorKind::Shell, e.to_string()))?;
    rx.await.unwrap_or_else(|_| Err(FsError::new(ErrorKind::Shell, "UI thread unavailable")))
}

/// Opens the Windows share sheet for files.
#[tauri::command]
pub async fn share(app: AppHandle, window: Window, items: Vec<String>, title: String) -> FsResult<()> {
    let files = blocking(move || aurel_win::share::prepare(&paths(items))).await?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let res = match hwnd_of(&window) {
            Some(h) => aurel_win::share::show(h, files, &title),
            None => Err(FsError::new(ErrorKind::Shell, "No window handle")),
        };
        let _ = tx.send(res);
    })
    .map_err(|e| FsError::new(ErrorKind::Shell, e.to_string()))?;
    rx.await.unwrap_or_else(|_| Err(FsError::new(ErrorKind::Shell, "UI thread unavailable")))
}

/// Ejects a removable drive, a disc or a mounted disc image (`path` is its root, such as `E:\\`).
#[tauri::command]
pub async fn eject(app: AppHandle, window: Window, path: String) -> FsResult<()> {
    let owner = hwnd_of(&window).map(|h| h.0 as isize);
    on_shell(&app, move || shell::eject(&PathBuf::from(path), owner.map(aurel_win::hwnd_from_raw))).await
}

/// Ctrl / Shift / Alt held right now (for copy-vs-move decisions on drops).
#[tauri::command]
pub fn key_state() -> aurel_win::dragdrop::KeyState {
    aurel_win::dragdrop::key_state()
}

/// Shows the native Explorer context menu (all shell extensions) on the UI thread.
#[tauri::command]
pub async fn shell_menu(
    app: AppHandle,
    window: Window,
    folder: String,
    items: Vec<String>,
    extended: bool,
    point: Option<(i32, i32)>,
    extras: Vec<ExtraItem>,
) -> FsResult<MenuOutcome> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let w = window.clone();
    app.run_on_main_thread(move || {
        let res = match hwnd_of(&w) {
            Some(h) => aurel_win::menu::show(h, &PathBuf::from(folder), &paths(items), extended, point, &extras),
            None => Err(FsError::new(ErrorKind::Shell, "No window handle")),
        };
        let _ = tx.send(res);
    })
    .map_err(|e| FsError::new(ErrorKind::Shell, e.to_string()))?;
    rx.await.unwrap_or_else(|_| Err(FsError::new(ErrorKind::Shell, "UI thread unavailable")))
}

#[cfg(test)]
mod tests {
    use super::is_web_address;

    #[test]
    fn only_web_and_mail_addresses_are_opened() {
        for good in ["https://example.com/a?b=1#c", "HTTP://example.com", "mailto:someone@example.com"] {
            assert!(is_web_address(good), "{good}");
        }
        for bad in ["", "https://", "file:///C:/Windows/System32/calc.exe", "calc.exe", r"C:\Windows\notepad.exe", r"\\server\share\a.exe", "ms-settings:", "javascript:alert(1)", "https://a\" --flag", "https://a\nb"] {
            assert!(!is_web_address(bad), "{bad}");
        }
    }
}
