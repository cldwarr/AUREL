//! Windows "Recent items" (`%APPDATA%\Microsoft\Windows\Recent`): the shortcuts Windows and
//! applications create when a file is opened. AUREL reads them for its Recent view and adds its
//! own opens with `SHAddToRecentDocs`, so both stay in step with Explorer's Quick access.

use crate::shell::read_link;
use serde::Serialize;
use std::path::{Path, PathBuf};
use windows::core::HSTRING;
use windows::Win32::UI::Shell::{SHAddToRecentDocs, SHARD_PATHW};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentItem {
    pub path: String,
    pub is_dir: bool,
    /// When it was last opened (time of the Recent shortcut), Unix ms.
    pub opened: i64,
}

fn recent_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|a| PathBuf::from(a).join("Microsoft\\Windows\\Recent"))
}

/// The most recently opened items that still exist, newest first. Must run on an STA thread.
pub fn list(limit: usize) -> Vec<RecentItem> {
    let Some(dir) = recent_dir() else { return vec![] };
    let Ok(entries) = aurel_fs::enumerate::read_dir_all(&dir) else { return vec![] };
    let mut links: Vec<_> = entries.into_iter().filter(|e| !e.is_dir && e.name.to_ascii_lowercase().ends_with(".lnk")).collect();
    links.sort_by_key(|e| std::cmp::Reverse(e.modified));
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    // read a few more than asked: some targets are gone or outside the file system
    for e in links.into_iter().take(limit * 2) {
        if out.len() >= limit {
            break;
        }
        let Ok(t) = read_link(&dir.join(&e.name)) else { continue };
        if t.path.is_empty() || !t.exists || !seen.insert(t.path.to_lowercase()) {
            continue;
        }
        out.push(RecentItem { path: t.path, is_dir: t.is_dir, opened: e.modified });
    }
    out
}

/// Records that a file was opened (shows up in Explorer's Recent and the app's jump list too).
pub fn add(path: &Path) {
    let p = HSTRING::from(path.as_os_str());
    unsafe { SHAddToRecentDocs(SHARD_PATHW.0 as u32, Some(p.as_ptr() as *const _)) };
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "reads the user's Recent folder; run locally with --include-ignored"]
    fn lists_recent_items() {
        crate::com::init_sta();
        let t0 = std::time::Instant::now();
        let r = super::list(50);
        eprintln!("{} items in {:?}: {:?}", r.len(), t0.elapsed(), r.iter().take(5).collect::<Vec<_>>());
        assert!(r.windows(2).all(|w| w[0].opened >= w[1].opened));
    }
}
