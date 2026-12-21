//! Search and folder sizes through Everything (voidtools). See `aurel_win::everything`.

use std::collections::HashMap;

use aurel_fs::{ErrorKind, FsError, FsResult};
use aurel_win::everything::{self as ev, EvError};
use serde::Deserialize;

use super::fs::blocking;

fn map_err(e: EvError) -> FsError {
    let kind = match e {
        EvError::Unavailable => ErrorKind::Unsupported,
        EvError::Timeout => ErrorKind::Busy,
        EvError::BadReply => ErrorKind::Io,
    };
    FsError::new(kind, e.to_string())
}

#[tauri::command]
pub async fn everything_status() -> FsResult<ev::Status> {
    blocking(|| Ok(ev::status())).await
}

/// Starts Everything in the notification area when it is installed but not running.
#[tauri::command]
pub async fn everything_start() -> FsResult<()> {
    blocking(|| ev::start().map_err(|e| FsError::new(ErrorKind::Io, format!("Everything couldn't be started: {e}")))).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchArgs {
    pub query: String,
    /// Search only below this folder; `None` = every indexed drive.
    pub scope: Option<String>,
    pub sort: ev::Sort,
    pub max_results: u32,
    #[serde(default)]
    pub match_case: bool,
    #[serde(default)]
    pub regex: bool,
    #[serde(default)]
    pub attributes: bool,
}

#[tauri::command]
pub async fn everything_search(args: SearchArgs) -> FsResult<ev::Results> {
    blocking(move || {
        let mut q = ev::Query::new(ev::scoped_search(args.scope.as_deref(), &args.query));
        q.sort = args.sort;
        q.max_results = args.max_results.max(1);
        q.match_case = args.match_case;
        q.regex = args.regex;
        q.attributes = args.attributes;
        ev::query(&q).map_err(map_err)
    })
    .await
}

/// Recursive sizes of the direct sub-folders of `dir` (lower-case name → bytes).
#[tauri::command]
pub async fn everything_folder_sizes(dir: String) -> FsResult<HashMap<String, u64>> {
    blocking(move || ev::folder_sizes(&dir).map_err(map_err)).await
}

#[tauri::command]
pub async fn everything_folder_size(path: String) -> FsResult<Option<u64>> {
    blocking(move || ev::folder_size(&path).map_err(map_err)).await
}

// ---- AUREL's own index (when Everything is not available) ------------------------------------

use crate::state::AppState;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use tauri::State;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexSettings {
    pub enabled: bool,
    pub roots: Vec<String>,
    pub excluded: Vec<String>,
}

#[tauri::command]
pub fn index_configure(state: State<'_, AppState>, settings: IndexSettings) -> aurel_index::Status {
    state.index.configure(aurel_index::Config { roots: settings.roots, excluded: settings.excluded }, settings.enabled);
    state.index.status()
}

#[tauri::command]
pub fn index_status(state: State<'_, AppState>) -> aurel_index::Status {
    state.index.status()
}

#[tauri::command]
pub fn index_rescan(state: State<'_, AppState>) {
    state.index.rescan();
}

#[tauri::command]
pub async fn index_search(state: State<'_, AppState>, query: aurel_index::Query) -> FsResult<aurel_index::Results> {
    let index = state.index.clone();
    blocking(move || Ok(index.search(&query))).await
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentArgs {
    pub text: String,
    /// Folder to search below; None = every indexed folder.
    pub scope: Option<String>,
    pub max_results: usize,
    pub job: u64,
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentResults {
    pub items: Vec<aurel_index::Hit>,
    pub total: usize,
    /// Which engines answered: "windows" (Windows Search) and/or "aurel" (files read by AUREL).
    pub sources: Vec<&'static str>,
    pub scanned: usize,
    /// Stopped at the time or result limit: there may be more matches.
    pub incomplete: bool,
}

fn hit_of(p: &Path) -> Option<aurel_index::Hit> {
    let e = aurel_fs::ops::stat(p).ok()?;
    Some(aurel_index::Hit {
        name: e.name,
        parent: p.parent().map(aurel_fs::path::display_string).unwrap_or_default(),
        is_dir: e.is_dir,
        size: if e.is_dir { -1 } else { e.size as i64 },
        modified: e.modified,
        attributes: e.attrs,
    })
}

/// Search inside files: Windows Search where the system indexer covers the folder, plus AUREL
/// reading text and Office files itself (from its own index, or a bounded walk of the folder).
#[tauri::command]
pub async fn content_search(state: State<'_, AppState>, args: ContentArgs) -> FsResult<ContentResults> {
    let flag = super::fs::register_job(&state, args.job);
    let index = state.index.clone();
    let shell = state.shell_search.clone();
    let job = args.job;
    let res = blocking(move || {
        let max = args.max_results.clamp(1, 5000);
        let deadline = Duration::from_secs(20);
        let mut seen = std::collections::HashSet::new();
        let mut paths: Vec<PathBuf> = Vec::new();
        let mut sources = Vec::new();
        // 1. the system indexer: instant, and knows formats AUREL cannot read (PDF, mail …)
        if let Some(scope) = args.scope.clone() {
            let text = args.text.clone();
            let found = shell.run(move || {
                let p = PathBuf::from(&scope);
                if aurel_win::wsearch::is_indexed(&p) {
                    aurel_win::wsearch::search(&p, aurel_win::wsearch::Match::Contents(&text), max, Instant::now() + Duration::from_secs(8)).ok()
                } else {
                    None
                }
            });
            if let Some(found) = found {
                sources.push("windows");
                for p in found {
                    if seen.insert(p.to_string_lossy().to_lowercase()) {
                        paths.push(p);
                    }
                }
            }
        }
        // 2. read the files
        let candidates = match index.content_candidates(args.scope.as_deref()) {
            Some(c) => c,
            None => match &args.scope {
                Some(s) => aurel_index::walk_candidates(Path::new(s), 200_000, &flag),
                None => Vec::new(),
            },
        };
        let candidates: Vec<PathBuf> = candidates.into_iter().filter(|p| !seen.contains(&p.to_string_lossy().to_lowercase())).collect();
        let out = aurel_index::content::search_files(&candidates, &args.text, max.saturating_sub(paths.len()).max(1), deadline, &flag);
        if flag.load(std::sync::atomic::Ordering::Relaxed) {
            return Err(FsError::cancelled());
        }
        sources.push("aurel");
        paths.extend(out.matches);
        let items: Vec<aurel_index::Hit> = paths.iter().take(max).filter_map(|p| hit_of(p)).collect();
        Ok(ContentResults { total: items.len(), items, sources, scanned: out.scanned, incomplete: out.incomplete })
    })
    .await;
    state.jobs.lock().remove(&job);
    res
}

/// File names from Windows Search (for folders the system indexer covers, without Everything or
/// the AUREL index). None when the folder is not indexed.
#[tauri::command]
pub async fn windows_search(state: State<'_, AppState>, text: String, scope: String, max_results: usize) -> FsResult<Option<aurel_index::Results>> {
    let shell = state.shell_search.clone();
    blocking(move || {
        let found = shell.run(move || {
            let p = PathBuf::from(&scope);
            if !aurel_win::wsearch::is_indexed(&p) {
                return Ok(None);
            }
            aurel_win::wsearch::search(&p, aurel_win::wsearch::Match::Names(&text), max_results.clamp(1, 5000), Instant::now() + Duration::from_secs(8)).map(Some)
        })?;
        Ok(found.map(|paths| {
            let items: Vec<aurel_index::Hit> = paths.iter().filter_map(|p| hit_of(p)).collect();
            aurel_index::Results { total: items.len(), items, covered: true }
        }))
    })
    .await
}

#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderSearch {
    #[serde(flatten)]
    pub results: aurel_index::Results,
    pub complete: bool,
}

/// Name search by walking a folder that no index covers.
#[tauri::command]
pub async fn folder_search(state: State<'_, AppState>, query: aurel_index::Query, job: u64) -> FsResult<FolderSearch> {
    let flag = super::fs::register_job(&state, job);
    let res = blocking(move || {
        let dir = query.scope.clone().unwrap_or_default();
        let (results, complete) = aurel_index::live_search(Path::new(&dir), &query, &flag, 500_000, Duration::from_secs(15));
        if flag.load(std::sync::atomic::Ordering::Relaxed) {
            return Err(FsError::cancelled());
        }
        Ok(FolderSearch { results, complete })
    })
    .await;
    state.jobs.lock().remove(&job);
    res
}
