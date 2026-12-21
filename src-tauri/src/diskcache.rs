//! Thumbnails kept on disk between launches, so big photo and video folders don't regenerate
//! them every time AUREL starts.
//!
//! * Location: `%LOCALAPPDATA%\AUREL\thumbs\<2 hex>\<sha256>.png`.
//! * Key: path (case-insensitive), pixel size and the file's modification time, so an edited file
//!   gets a fresh thumbnail and the stale one ages out.
//! * Size is capped; when the cap is passed, the least recently used files are removed down to
//!   80 % of it. A hit refreshes the file's timestamp.
//! * Everything is best effort: a cache that can't be read or written just means regeneration.

use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::SystemTime;

pub struct DiskCache {
    dir: Option<PathBuf>,
    cap: u64,
    size: AtomicU64,
    evicting: AtomicBool,
}

impl DiskCache {
    pub fn new(cap: u64) -> Self {
        let dir = std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("AUREL").join("thumbs"));
        Self { dir, cap, size: AtomicU64::new(0), evicting: AtomicBool::new(false) }
    }

    /// Measures the cache in the background (and trims it if it is over the cap).
    pub fn start(self: &std::sync::Arc<Self>) {
        let me = self.clone();
        std::thread::Builder::new()
            .name("aurel-thumbcache".into())
            .spawn(move || {
                let total = me.files().iter().map(|f| f.1).sum();
                me.size.store(total, Ordering::Relaxed);
                me.trim();
            })
            .ok();
    }

    fn file_for(&self, key: &str) -> Option<PathBuf> {
        let dir = self.dir.as_ref()?;
        let hash = Sha256::digest(key.as_bytes());
        let hex: String = hash.iter().map(|b| format!("{b:02x}")).collect();
        Some(dir.join(&hex[..2]).join(format!("{hex}.png")))
    }

    pub fn get(&self, key: &str) -> Option<Vec<u8>> {
        let file = self.file_for(key)?;
        let data = fs::read(&file).ok()?;
        if let Ok(f) = fs::File::options().write(true).open(&file) {
            let _ = f.set_modified(SystemTime::now()); // recently used
        }
        Some(data)
    }

    pub fn put(&self, key: &str, data: &[u8]) {
        let Some(file) = self.file_for(key) else { return };
        let Some(parent) = file.parent() else { return };
        if fs::create_dir_all(parent).is_err() {
            return;
        }
        // write to a temp name, then move into place: readers never see half a file
        let tmp = parent.join(format!("{}.{}.tmp", file.file_name().unwrap_or_default().to_string_lossy(), std::process::id()));
        if fs::write(&tmp, data).is_err() {
            let _ = fs::remove_file(&tmp);
            return;
        }
        if fs::rename(&tmp, &file).is_err() {
            let _ = fs::remove_file(&tmp);
            return;
        }
        if self.size.fetch_add(data.len() as u64, Ordering::Relaxed) + data.len() as u64 > self.cap {
            self.trim();
        }
    }

    fn files(&self) -> Vec<(PathBuf, u64, SystemTime)> {
        let mut out = Vec::new();
        let Some(dir) = &self.dir else { return out };
        let Ok(rd) = fs::read_dir(dir) else { return out };
        for sub in rd.flatten() {
            let Ok(inner) = fs::read_dir(sub.path()) else { continue };
            for f in inner.flatten() {
                if let Ok(md) = f.metadata() {
                    if md.is_file() {
                        out.push((f.path(), md.len(), md.modified().unwrap_or(SystemTime::UNIX_EPOCH)));
                    }
                }
            }
        }
        out
    }

    /// Removes the least recently used thumbnails until the cache is at 80 % of its cap.
    fn trim(&self) {
        if self.size.load(Ordering::Relaxed) <= self.cap || self.evicting.swap(true, Ordering::SeqCst) {
            return;
        }
        let mut files = self.files();
        let mut total: u64 = files.iter().map(|f| f.1).sum();
        files.sort_by_key(|f| f.2);
        let target = self.cap / 10 * 8;
        for (path, len, _) in files {
            if total <= target {
                break;
            }
            if fs::remove_file(&path).is_ok() {
                total -= len;
            }
        }
        self.size.store(total, Ordering::Relaxed);
        self.evicting.store(false, Ordering::SeqCst);
    }

    pub fn size(&self) -> u64 {
        self.size.load(Ordering::Relaxed)
    }

    /// Deletes every cached thumbnail (only files this cache created: `*.png` / `*.tmp` in its folders).
    pub fn clear(&self) -> u64 {
        let mut freed = 0;
        for (path, len, _) in self.files() {
            let ext_ok = path.extension().is_some_and(|e| e == "png" || e == "tmp");
            if ext_ok && fs::remove_file(&path).is_ok() {
                freed += len;
            }
        }
        if let Some(dir) = &self.dir {
            if let Ok(rd) = fs::read_dir(dir) {
                for sub in rd.flatten() {
                    let _ = fs::remove_dir(sub.path()); // only succeeds when empty
                }
            }
        }
        self.size.store(0, Ordering::Relaxed);
        freed
    }

    #[allow(dead_code)]
    pub fn dir(&self) -> Option<&Path> {
        self.dir.as_deref()
    }
}
