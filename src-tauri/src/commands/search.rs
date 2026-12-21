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
