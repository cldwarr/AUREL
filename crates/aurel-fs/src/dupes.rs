//! Duplicate file detection: files are grouped by size, then by a hash of their first 64 KB,
//! then by a full SHA-256 — so most files are never read and the expensive step only runs on
//! real candidates. Links are not followed; empty files are ignored.

use crate::entry::attr;
use crate::enumerate::read_dir_all;
use crate::error::{FsError, FsResult};
use crate::path::{display_string, to_extended};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DupFile {
    pub path: String,
    pub modified: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DupGroup {
    pub size: u64,
    pub hash: String,
    pub files: Vec<DupFile>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DupProgress {
    /// "scan" | "compare"
    pub phase: &'static str,
    pub files: u64,
    /// Candidates hashed so far / to hash (compare phase).
    pub hashed: u64,
    pub to_hash: u64,
}

fn hash(path: &Path, limit: Option<u64>, cancel: &AtomicBool) -> FsResult<[u8; 32]> {
    let mut f = std::fs::File::open(to_extended(path)?).map_err(|e| FsError::io(e, path))?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    let mut left = limit.unwrap_or(u64::MAX);
    while left > 0 {
        if cancel.load(Ordering::Relaxed) {
            return Err(FsError::cancelled());
        }
        let want = buf.len().min(left as usize);
        let n = f.read(&mut buf[..want]).map_err(|e| FsError::io(e, path))?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
        left -= n as u64;
    }
    Ok(h.finalize().into())
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Finds files with identical contents below `roots` (files of at least `min_size` bytes).
/// Groups are ordered by wasted space, largest first.
pub fn find_duplicates(roots: &[PathBuf], min_size: u64, cancel: &AtomicBool, mut progress: impl FnMut(&DupProgress)) -> FsResult<Vec<DupGroup>> {
    let mut p = DupProgress { phase: "scan", ..Default::default() };
    let mut by_size: HashMap<u64, Vec<(PathBuf, i64)>> = HashMap::new();
    let mut seen_dirs = std::collections::HashSet::new();
    let mut stack: Vec<PathBuf> = roots.to_vec();
    while let Some(dir) = stack.pop() {
        if cancel.load(Ordering::Relaxed) {
            return Err(FsError::cancelled());
        }
        // the same folder given twice (or nested roots) is read once
        if !seen_dirs.insert(display_string(&dir).to_lowercase()) {
            continue;
        }
        let Ok(entries) = read_dir_all(&dir) else { continue };
        for e in entries {
            let path = dir.join(&e.name);
            if e.is_dir {
                if e.link == 0 {
                    stack.push(path);
                }
                continue;
            }
            // placeholders of cloud files would be downloaded by reading them
            if e.link != 0 || e.size == 0 || e.size < min_size || e.attrs & (attr::OFFLINE | attr::RECALL_ON_DATA_ACCESS | attr::RECALL_ON_OPEN) != 0 {
                continue;
            }
            p.files += 1;
            by_size.entry(e.size).or_default().push((path, e.modified));
        }
        if p.files % 512 == 0 {
            progress(&p);
        }
    }
    by_size.retain(|_, v| v.len() > 1);
    p.phase = "compare";
    p.to_hash = by_size.values().map(|v| v.len() as u64).sum();
    progress(&p);
    let mut groups = Vec::new();
    for (size, files) in by_size {
        // 1. first 64 KB (enough to tell most different files apart)
        let mut by_head: HashMap<[u8; 32], Vec<(PathBuf, i64)>> = HashMap::new();
        for (path, m) in files {
            p.hashed += 1;
            if let Ok(h) = hash(&path, Some(64 * 1024), cancel) {
                by_head.entry(h).or_default().push((path, m));
            } else if cancel.load(Ordering::Relaxed) {
                return Err(FsError::cancelled());
            }
            if p.hashed % 32 == 0 {
                progress(&p);
            }
        }
        // 2. the whole file, only where the beginnings matched (small files are already complete)
        for (head, same) in by_head.into_iter().filter(|(_, v)| v.len() > 1) {
            let mut by_full: HashMap<[u8; 32], Vec<(PathBuf, i64)>> = HashMap::new();
            if size <= 64 * 1024 {
                by_full.insert(head, same);
            } else {
                for (path, m) in same {
                    if let Ok(h) = hash(&path, None, cancel) {
                        by_full.entry(h).or_default().push((path, m));
                    } else if cancel.load(Ordering::Relaxed) {
                        return Err(FsError::cancelled());
                    }
                }
            }
            for (h, v) in by_full.into_iter().filter(|(_, v)| v.len() > 1) {
                let mut files: Vec<DupFile> = v.into_iter().map(|(path, modified)| DupFile { path: display_string(&path), modified }).collect();
                files.sort_by(|a, b| a.path.to_lowercase().cmp(&b.path.to_lowercase()));
                groups.push(DupGroup { size, hash: hex(&h), files });
            }
        }
    }
    groups.sort_by_key(|g| std::cmp::Reverse(g.size * (g.files.len() as u64 - 1)));
    progress(&p);
    Ok(groups)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_only_identical_files() {
        let t = tempfile::tempdir().unwrap();
        let a = t.path().join("а");
        let b = t.path().join("b/deeper");
        std::fs::create_dir_all(&a).unwrap();
        std::fs::create_dir_all(&b).unwrap();
        let big: Vec<u8> = (0..300_000u32).map(|i| (i % 251) as u8).collect();
        let mut big2 = big.clone();
        *big2.last_mut().unwrap() ^= 1; // same size, same first 64 KB, different end
        std::fs::write(a.join("фото.jpg"), &big).unwrap();
        std::fs::write(b.join("фото (копия).jpg"), &big).unwrap();
        std::fs::write(b.join("almost.jpg"), &big2).unwrap();
        std::fs::write(a.join("x.txt"), b"same").unwrap();
        std::fs::write(b.join("y.txt"), b"same").unwrap();
        std::fs::write(b.join("z.txt"), b"diff").unwrap();
        std::fs::write(a.join("empty1"), b"").unwrap();
        std::fs::write(b.join("empty2"), b"").unwrap();
        let stop = AtomicBool::new(false);
        let mut phases = Vec::new();
        // the same root twice must not report a file as its own duplicate
        let g = find_duplicates(&[t.path().to_path_buf(), t.path().to_path_buf()], 1, &stop, |p| phases.push(p.phase)).unwrap();
        assert_eq!(g.len(), 2, "{g:?}");
        assert_eq!(g[0].size, 300_000);
        assert_eq!(g[0].files.len(), 2);
        assert!(g[0].files.iter().all(|f| f.path.contains("фото")));
        assert_eq!(g[1].files.len(), 2);
        assert!(phases.contains(&"compare"));
        // minimum size filters the small pair out
        let g = find_duplicates(&[t.path().to_path_buf()], 1000, &stop, |_| {}).unwrap();
        assert_eq!(g.len(), 1);
        stop.store(true, Ordering::Relaxed);
        assert!(find_duplicates(&[t.path().to_path_buf()], 1, &stop, |_| {}).is_err());
    }
}
