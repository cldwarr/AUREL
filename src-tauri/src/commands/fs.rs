use crate::state::AppState;
use aurel_fs::ops::{self, Details, SizeInfo};
use aurel_fs::path::display_string;
use aurel_fs::{enumerate, Entry, ErrorKind, FsError, FsResult};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Instant;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, State};

/// Runs blocking filesystem work off the main thread.
pub async fn blocking<T: Send + 'static>(f: impl FnOnce() -> FsResult<T> + Send + 'static) -> FsResult<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .unwrap_or_else(|e| Err(FsError::new(ErrorKind::Io, format!("worker failed: {e}"))))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListResult {
    pub path: String,
    pub total: usize,
    pub elapsed_ms: u64,
}

/// Streams a directory listing in batches over `on_batch`.
#[tauri::command]
pub async fn list_dir(path: String, on_batch: Channel<Vec<Entry>>) -> FsResult<ListResult> {
    blocking(move || {
        let start = Instant::now();
        let p = PathBuf::from(&path);
        // a ZIP file, or a folder inside one, is listed from the archive (read-only)
        if let Some((archive, inner)) = aurel_archive::split_browsable(&p) {
            let entries = aurel_archive::list_zip(&archive, &inner)?;
            let total = entries.len();
            for chunk in entries.chunks(3000) {
                if on_batch.send(chunk.to_vec()).is_err() {
                    break;
                }
            }
            return Ok(ListResult { path: display_string(&p), total, elapsed_ms: start.elapsed().as_millis() as u64 });
        }
        let md = std::fs::metadata(aurel_fs::path::to_extended(&p)?).map_err(|e| FsError::io(e, &p))?;
        if !md.is_dir() {
            return Err(FsError::new(ErrorKind::NotADirectory, "This is not a folder.").with_path(&p));
        }
        let total = enumerate::enumerate_dir(&p, 3000, None, |batch| on_batch.send(batch).is_ok())?;
        Ok(ListResult { path: display_string(&p), total, elapsed_ms: start.elapsed().as_millis() as u64 })
    })
    .await
}

#[tauri::command]
pub async fn list_subdirs(path: String, include_hidden: bool) -> FsResult<Vec<Entry>> {
    blocking(move || enumerate::list_subdirs(Path::new(&path), include_hidden)).await
}

#[tauri::command]
pub async fn stat(path: String) -> FsResult<Entry> {
    blocking(move || ops::stat(Path::new(&path))).await
}

#[tauri::command]
pub async fn details(path: String) -> FsResult<Details> {
    blocking(move || ops::details(Path::new(&path))).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Resolved {
    pub path: String,
    pub is_dir: bool,
}

fn expand_env(input: &str) -> String {
    let mut out = String::new();
    let mut rest = input;
    while let Some(start) = rest.find('%') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        match after.find('%') {
            Some(end) => {
                let var = &after[..end];
                match std::env::var(var) {
                    Ok(v) if !var.is_empty() => out.push_str(&v),
                    _ => {
                        out.push('%');
                        out.push_str(var);
                        out.push('%');
                    }
                }
                rest = &after[end + 1..];
            }
            None => {
                out.push('%');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Address-bar input → absolute path. Supports `%VAR%`, `~`, relative paths, `/` separators,
/// bare drive letters (`d:`) and UNC paths.
#[tauri::command]
pub async fn resolve_path(input: String, cwd: Option<String>) -> FsResult<Resolved> {
    blocking(move || {
        let mut s = expand_env(input.trim().trim_matches('"')).replace('/', "\\");
        if s == "~" || s.starts_with("~\\") {
            let home = std::env::var("USERPROFILE").unwrap_or_default();
            s = format!("{home}{}", &s[1..]);
        }
        if s.len() == 2 && s.ends_with(':') {
            s.push('\\');
        }
        let mut p = PathBuf::from(&s);
        if p.is_relative() {
            if let Some(c) = &cwd {
                p = Path::new(c).join(p);
            }
        }
        // a folder inside a ZIP (typed into the address bar) is browsable too
        if let Some((archive, inner)) = aurel_archive::split_browsable(&p) {
            if !inner.is_empty() {
                aurel_archive::list_zip(&archive, &inner)?;
                return Ok(Resolved { path: display_string(&p), is_dir: true });
            }
        }
        let ext = aurel_fs::path::to_extended(&p)?;
        let md = std::fs::metadata(&ext).map_err(|e| FsError::io(e, &p))?;
        Ok(Resolved { path: display_string(&ext), is_dir: md.is_dir() })
    })
    .await
}

#[tauri::command]
pub async fn create_folder(parent: String, name: Option<String>) -> FsResult<String> {
    blocking(move || {
        let parent = PathBuf::from(parent);
        let name = match name {
            Some(n) => n,
            None => ops::unique_name(&parent, "New folder")?,
        };
        ops::create_folder(&parent, &name).map(|p| display_string(&p))
    })
    .await
}

#[tauri::command]
pub async fn create_file(parent: String, name: String) -> FsResult<String> {
    blocking(move || {
        let parent = PathBuf::from(parent);
        let name = ops::unique_name(&parent, &name)?;
        ops::create_file(&parent, &name).map(|p| display_string(&p))
    })
    .await
}

#[tauri::command]
pub async fn rename(path: String, new_name: String) -> FsResult<String> {
    blocking(move || ops::rename(Path::new(&path), &new_name).map(|p| display_string(&p))).await
}

/// Renames many items at once (all or nothing); returns the pairs that undo it.
#[tauri::command]
pub async fn batch_rename(items: Vec<ops::RenamePair>) -> FsResult<Vec<ops::RenamePair>> {
    blocking(move || ops::batch_rename(&items)).await
}

#[tauri::command]
pub async fn delete_permanent(paths: Vec<String>) -> FsResult<()> {
    blocking(move || {
        let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
        ops::delete_permanent(&paths, None)
    })
    .await
}

#[tauri::command]
pub async fn set_attributes(path: String, readonly: Option<bool>, hidden: Option<bool>) -> FsResult<()> {
    blocking(move || ops::set_attributes(Path::new(&path), readonly, hidden)).await
}

#[tauri::command]
pub async fn preview_text(path: String, max_bytes: usize) -> FsResult<ops::TextPreview> {
    blocking(move || ops::text_preview(Path::new(&path), max_bytes.min(4 * 1024 * 1024))).await
}

#[tauri::command]
pub fn needs_confirmation(paths: Vec<String>) -> bool {
    paths.iter().any(|p| aurel_fs::policy::needs_confirmation(Path::new(p)))
}

pub(crate) fn register_job(state: &State<'_, AppState>, job: u64) -> Arc<AtomicBool> {
    let flag = Arc::new(AtomicBool::new(false));
    state.jobs.lock().insert(job, flag.clone());
    flag
}

#[tauri::command]
pub async fn folder_size(app: AppHandle, state: State<'_, AppState>, path: String, job: u64) -> FsResult<SizeInfo> {
    let flag = register_job(&state, job);
    let res = blocking(move || {
        ops::folder_size(Path::new(&path), &flag, |info| {
            let _ = app.emit("size-progress", serde_json::json!({ "job": job, "info": info }));
        })
    })
    .await;
    state.jobs.lock().remove(&job);
    res
}

#[tauri::command]
pub async fn hash_file(state: State<'_, AppState>, path: String, job: u64) -> FsResult<String> {
    let flag = register_job(&state, job);
    let res = blocking(move || ops::hash_sha256(Path::new(&path), &flag)).await;
    state.jobs.lock().remove(&job);
    res
}

/// Metadata of many paths at once (None for items that no longer exist).
#[tauri::command]
pub async fn stat_many(paths: Vec<String>) -> FsResult<Vec<Option<Entry>>> {
    blocking(move || Ok(paths.iter().map(|p| ops::stat(Path::new(p)).ok()).collect())).await
}

/// Groups of identical files below the given folders. Progress arrives as `dup-progress` events.
#[tauri::command]
pub async fn find_duplicates(app: AppHandle, state: State<'_, AppState>, roots: Vec<String>, min_size: u64, job: u64) -> FsResult<Vec<aurel_fs::dupes::DupGroup>> {
    let flag = register_job(&state, job);
    let res = blocking(move || {
        let roots: Vec<PathBuf> = roots.into_iter().map(PathBuf::from).collect();
        let mut last = Instant::now();
        aurel_fs::dupes::find_duplicates(&roots, min_size, &flag, |p| {
            if last.elapsed().as_millis() > 120 {
                last = Instant::now();
                let _ = app.emit("dup-progress", serde_json::json!({ "job": job, "progress": p }));
            }
        })
    })
    .await;
    state.jobs.lock().remove(&job);
    res
}

#[tauri::command]
pub fn cancel_job(state: State<'_, AppState>, job: u64) {
    if let Some(f) = state.jobs.lock().get(&job) {
        f.store(true, std::sync::atomic::Ordering::SeqCst);
    }
}

#[tauri::command]
pub fn watch_dir(state: State<'_, AppState>, key: String, path: String) {
    state.watchers.watch(key, path);
}

#[tauri::command]
pub fn unwatch_dir(state: State<'_, AppState>, key: String) {
    state.watchers.unwatch(&key);
}
