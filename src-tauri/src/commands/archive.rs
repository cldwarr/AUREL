//! Archive jobs (extract, copy out of a ZIP, compress). They run in the background and report
//! through the same events as copy / move jobs, so they appear in the Transfers panel.

use crate::commands::fs::blocking;
use crate::state::AppState;
use aurel_archive::{Report, Status, Target};
use aurel_fs::path::display_string;
use aurel_fs::{ErrorKind, FsError, FsResult};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, State};

/// Archive job ids live far above the transfer engine's, so the two never collide.
static NEXT: AtomicU64 = AtomicU64::new(1 << 40);

fn progress_json(s: &Status, started: Instant) -> serde_json::Value {
    let secs = started.elapsed().as_secs_f64().max(0.001);
    let speed = s.bytes_done as f64 / secs;
    let eta = (speed > 1.0 && s.bytes_total > s.bytes_done).then(|| ((s.bytes_total - s.bytes_done) as f64 / speed) as u64);
    serde_json::json!({
        "phase": "running",
        "bytesDone": s.bytes_done,
        "bytesTotal": s.bytes_total,
        "itemsDone": s.items_done,
        "itemsTotal": s.items_total,
        "current": s.current,
        "bytesPerSec": speed as u64,
        "etaSecs": eta,
    })
}

/// Starts `work` as a background job: emits transfer-started / -progress / -done.
fn spawn_job(
    app: AppHandle,
    state: &State<'_, AppState>,
    op: &'static str,
    count: usize,
    dest: &Path,
    work: impl FnOnce(&AtomicBool, &mut dyn FnMut(&Status)) -> FsResult<Report> + Send + 'static,
) -> u64 {
    let job = NEXT.fetch_add(1, Ordering::SeqCst);
    let cancel = Arc::new(AtomicBool::new(false));
    state.jobs.lock().insert(job, cancel.clone());
    let _ = app.emit("transfer-started", serde_json::json!({ "job": job, "info": { "op": op, "count": count, "dest": display_string(dest) } }));
    tauri::async_runtime::spawn_blocking(move || {
        let started = Instant::now();
        let app2 = app.clone();
        let mut on_progress = move |s: &Status| {
            let _ = app2.emit("transfer-progress", serde_json::json!({ "job": job, "progress": progress_json(s, started) }));
        };
        let res = work(&cancel, &mut on_progress);
        let report = match res {
            Ok(r) => serde_json::json!({
                "completed": r.completed,
                "skipped": r.skipped.len(),
                "skippedNames": r.skipped,
                "errors": [],
                "cancelled": r.cancelled,
                "created": r.created,
            }),
            Err(e) => serde_json::json!({
                "completed": 0,
                "skipped": 0,
                "errors": [e],
                "cancelled": e.kind == ErrorKind::Cancelled,
                "created": [],
            }),
        };
        app.state::<AppState>().jobs.lock().remove(&job);
        let _ = app.emit("transfer-done", serde_json::json!({ "job": job, "report": report }));
    });
    job
}

/// Extracts a whole archive: into a new folder next to `dest` contents ("Extract All") or
/// directly into `dest` ("Extract Here").
#[tauri::command]
pub fn archive_extract(app: AppHandle, state: State<'_, AppState>, path: String, dest: String, here: bool) -> FsResult<u64> {
    let archive = PathBuf::from(path);
    if aurel_archive::format_of(&archive.to_string_lossy()).is_none() {
        return Err(FsError::new(ErrorKind::Unsupported, "AUREL can't extract this kind of file.").with_path(&archive));
    }
    let dest = PathBuf::from(dest);
    let d2 = dest.clone();
    Ok(spawn_job(app, &state, "extract", 1, &dest, move |cancel, progress| {
        aurel_archive::extract(&archive, &d2, if here { Target::Here } else { Target::NewFolder }, cancel, progress)
    }))
}

/// Copies items out of a browsed ZIP (all from the same archive) into `dest`.
#[tauri::command]
pub fn archive_copy_out(app: AppHandle, state: State<'_, AppState>, paths: Vec<String>, dest: String) -> FsResult<u64> {
    let mut archive: Option<PathBuf> = None;
    let mut inner = Vec::new();
    for p in &paths {
        let (a, i) = aurel_archive::split_browsable(Path::new(p)).ok_or_else(|| FsError::new(ErrorKind::NotFound, "The item could not be found.").with_path(p))?;
        if archive.as_ref().is_some_and(|x| x != &a) {
            return Err(FsError::new(ErrorKind::Unsupported, "Items from different archives can't be copied together."));
        }
        archive = Some(a);
        inner.push(i);
    }
    let Some(archive) = archive else { return Ok(0) };
    let dest = PathBuf::from(dest);
    let d2 = dest.clone();
    Ok(spawn_job(app, &state, "extract", paths.len(), &dest, move |cancel, progress| {
        aurel_archive::extract_entries(&archive, &inner, &d2, cancel, progress)
    }))
}

/// Compresses items into a new ZIP in `dest` (a free name is chosen).
#[tauri::command]
pub fn archive_create(app: AppHandle, state: State<'_, AppState>, paths: Vec<String>, dest: String, name: String) -> FsResult<u64> {
    aurel_fs::path::validate_name(&name)?;
    let sources: Vec<PathBuf> = paths.iter().map(PathBuf::from).collect();
    let dest = PathBuf::from(dest);
    let d2 = dest.clone();
    Ok(spawn_job(app, &state, "compress", sources.len(), &dest, move |cancel, progress| {
        aurel_archive::create_zip(&sources, &d2, &name, cancel, progress).map(|(_, r)| r)
    }))
}

/// Extracts one file of a browsed ZIP to a temporary read-only copy and returns its path,
/// so it can be opened with its app.
#[tauri::command]
pub async fn archive_open_copy(path: String) -> FsResult<String> {
    blocking(move || {
        let (archive, inner) = aurel_archive::split_browsable(Path::new(&path))
            .ok_or_else(|| FsError::new(ErrorKind::NotFound, "The item could not be found.").with_path(&path))?;
        aurel_archive::extract_for_open(&archive, &inner).map(|p| display_string(&p))
    })
    .await
}
