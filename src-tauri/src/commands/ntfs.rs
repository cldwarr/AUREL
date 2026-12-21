//! NTFS details: permissions, alternate data streams, hard links.

use super::fs::blocking;
use aurel_fs::FsResult;
use aurel_win::ntfs;
use serde::Serialize;
use std::path::PathBuf;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NtfsInfo {
    pub streams: Vec<ntfs::Stream>,
    pub link_count: u32,
    /// Only listed when there is more than one name.
    pub links: Vec<String>,
}

#[tauri::command]
pub async fn file_security(path: String) -> FsResult<ntfs::Security> {
    blocking(move || ntfs::security(&PathBuf::from(path))).await
}

/// Streams and hard links in one call (cheap; shown with the file's details).
#[tauri::command]
pub async fn ntfs_info(path: String) -> FsResult<NtfsInfo> {
    blocking(move || {
        let p = PathBuf::from(path);
        let is_dir = p.is_dir();
        let streams = ntfs::streams(&p).unwrap_or_default();
        let link_count = if is_dir { 1 } else { ntfs::link_count(&p).unwrap_or(1) };
        let links = if link_count > 1 { ntfs::hard_links(&p).unwrap_or_default() } else { vec![] };
        Ok(NtfsInfo { streams, link_count, links })
    })
    .await
}

#[tauri::command]
pub async fn read_stream(path: String, stream: String) -> FsResult<String> {
    blocking(move || ntfs::read_stream(&PathBuf::from(path), &stream, 64 * 1024)).await
}

#[tauri::command]
pub async fn unblock_file(paths: Vec<String>) -> FsResult<()> {
    blocking(move || paths.iter().try_for_each(|p| ntfs::unblock(&PathBuf::from(p)))).await
}

#[tauri::command]
pub async fn create_hard_link(existing: String, link: String) -> FsResult<String> {
    blocking(move || {
        let l = PathBuf::from(&link);
        ntfs::create_hard_link(&PathBuf::from(existing), &l)?;
        Ok(link)
    })
    .await
}
