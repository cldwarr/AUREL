//! Network shares and computers, and shell-namespace folders (phones and cameras over MTP).

use super::fs::blocking;
use super::shell::hwnd_of;
use aurel_fs::{ErrorKind, FsError, FsResult};
use aurel_win::namespace::{self, Share, ShellItem};
use std::time::Duration;
use tauri::{AppHandle, Manager, Window};

/// Runs shell work on its own STA thread: copies to a phone can take minutes and must not hold
/// up the shared shell thread (icons, menus).
fn sta<T: Send + 'static>(f: impl FnOnce() -> FsResult<T> + Send + 'static) -> FsResult<T> {
    std::thread::spawn(move || {
        aurel_win::com::init_sta();
        f()
    })
    .join()
    .unwrap_or_else(|_| Err(FsError::new(ErrorKind::Shell, "The shell operation failed.")))
}

fn owner(window: &Window) -> Option<isize> {
    hwnd_of(window).map(|h| h.0 as isize)
}

#[tauri::command]
pub async fn net_shares(server: String) -> FsResult<Vec<Share>> {
    blocking(move || namespace::net_shares(&server)).await
}

/// Computers Windows sees on the network. Gives up after 12 s (discovery can hang).
#[tauri::command]
pub async fn network_computers() -> FsResult<Vec<ShellItem>> {
    blocking(|| {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            aurel_win::com::init_sta();
            let _ = tx.send(namespace::network_computers());
        });
        rx.recv_timeout(Duration::from_secs(12)).unwrap_or_else(|_| Err(FsError::new(ErrorKind::Busy, "Network discovery is taking too long.")))
    })
    .await
}

#[tauri::command]
pub async fn shell_devices() -> FsResult<Vec<ShellItem>> {
    blocking(|| sta(namespace::devices)).await
}

#[tauri::command]
pub async fn shell_list(id: String) -> FsResult<Vec<ShellItem>> {
    blocking(move || sta(move || namespace::list(&id))).await
}

#[tauri::command]
pub async fn shell_info(id: String) -> FsResult<ShellItem> {
    blocking(move || sta(move || namespace::info(&id))).await
}

#[tauri::command]
pub async fn shell_parent(id: String) -> FsResult<Option<ShellItem>> {
    blocking(move || sta(move || namespace::parent(&id))).await
}

/// Copies or moves items (shell ids or plain paths) into a folder (shell id or path). Returns
/// false when the user cancelled part of it.
#[tauri::command]
pub async fn shell_transfer(window: Window, ids: Vec<String>, dest: String, move_items: bool) -> FsResult<bool> {
    let h = owner(&window);
    blocking(move || sta(move || namespace::transfer(&ids, &dest, move_items, h.map(aurel_win::hwnd_from_raw)))).await
}

#[tauri::command]
pub async fn shell_delete(window: Window, ids: Vec<String>) -> FsResult<bool> {
    let h = owner(&window);
    blocking(move || sta(move || namespace::delete(&ids, h.map(aurel_win::hwnd_from_raw)))).await
}

#[tauri::command]
pub async fn shell_new_folder(window: Window, dest: String, name: String) -> FsResult<()> {
    let h = owner(&window);
    blocking(move || sta(move || namespace::new_folder(&dest, &name, h.map(aurel_win::hwnd_from_raw)))).await
}

/// Copies a device file to a temporary folder so normal apps can open it; returns that path.
#[tauri::command]
pub async fn shell_open_copy(app: AppHandle, window: Window, id: String) -> FsResult<String> {
    let base = app.path().app_cache_dir().map_err(|e| FsError::new(ErrorKind::Io, e.to_string()))?.join("device-files");
    let h = owner(&window);
    blocking(move || {
        let dir = base.join(format!("{:x}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)));
        std::fs::create_dir_all(&dir).map_err(|e| FsError::io(e, &dir))?;
        let dest = dir.to_string_lossy().to_string();
        let item = sta({
            let id = id.clone();
            move || {
                let info = namespace::info(&id)?;
                namespace::transfer(&[id], &dest, false, h.map(aurel_win::hwnd_from_raw))?;
                Ok(info)
            }
        })?;
        let local = dir.join(&item.name);
        if local.exists() {
            return Ok(local.to_string_lossy().to_string());
        }
        // the shell may add the extension the display name hides
        std::fs::read_dir(&dir)
            .ok()
            .and_then(|mut r| r.next())
            .and_then(|e| e.ok())
            .map(|e| e.path().to_string_lossy().to_string())
            .ok_or_else(|| FsError::new(ErrorKind::NotFound, "The file couldn't be copied from the device."))
    })
    .await
}
