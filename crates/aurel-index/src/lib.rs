//! AUREL's own search index, for machines without Everything.
//!
//! * **Background scan** of the configured folders on several threads; the previous tree stays
//!   searchable while a new one is built.
//! * **Live updates**: a recursive `ReadDirectoryChangesW` watcher per root; changed folders are
//!   re-read one level deep and reconciled (no rescans of the whole disk).
//! * **On-disk cache**: the tree is saved compactly and loaded at start, so search works at once.
//! * **Excluded folders** are neither scanned nor watched for.
//! * Content search reads candidate files from the index (see [`content`]).

pub mod content;
pub mod query;
pub mod scan;
mod tree;

pub use query::{Hit, Query, Results, Sort};
pub use scan::Config;
pub use tree::Tree;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use parking_lot::{Mutex, RwLock};
use serde::Serialize;
use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub enabled: bool,
    /// "off" | "scanning" | "ready"
    pub state: &'static str,
    pub entries: usize,
    /// Folders read by the scan that is running.
    pub folders_scanned: usize,
    pub roots: Vec<String>,
    pub excluded: Vec<String>,
    /// Duration of the last complete scan.
    pub last_scan_ms: u64,
    /// When the last complete scan finished (Unix ms; 0 = never, the tree came from the cache).
    pub scanned_at: i64,
}

enum Msg {
    Changed(PathBuf),
    Rescan,
}

struct Inner {
    tree: RwLock<Tree>,
    cfg: Mutex<(Config, bool)>,
    cache: Option<PathBuf>,
    scanning: AtomicBool,
    progress: AtomicUsize,
    cancel: Mutex<Arc<AtomicBool>>,
    watchers: Mutex<Vec<RecommendedWatcher>>,
    dirty: AtomicBool,
    last_scan: Mutex<(u64, i64)>,
    /// Folders changed while a scan was running: re-read once the new tree is in place.
    during_scan: Mutex<HashSet<PathBuf>>,
    tx: Sender<Msg>,
}

/// The index service. Cheap to clone.
#[derive(Clone)]
pub struct Index(Arc<Inner>);

fn header_of(cfg: &Config) -> String {
    let mut h = String::from("roots\n");
    for r in &cfg.roots {
        h.push_str(&tree::norm(r));
        h.push('\n');
    }
    h.push_str("excluded\n");
    for e in &cfg.excluded {
        h.push_str(&tree::norm(e));
        h.push('\n');
    }
    h
}

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

impl Index {
    /// `cache`: where the tree is saved (None = memory only).
    pub fn new(cache: Option<PathBuf>) -> Index {
        let (tx, rx) = channel::<Msg>();
        let inner = Arc::new(Inner {
            tree: RwLock::new(Tree::default()),
            cfg: Mutex::new((Config::default(), false)),
            cache,
            scanning: AtomicBool::new(false),
            progress: AtomicUsize::new(0),
            cancel: Mutex::new(Arc::new(AtomicBool::new(false))),
            watchers: Mutex::new(Vec::new()),
            dirty: AtomicBool::new(false),
            last_scan: Mutex::new((0, 0)),
            during_scan: Mutex::new(HashSet::new()),
            tx,
        });
        // live updates: coalesce bursts, then re-read each changed folder once
        let weak = Arc::downgrade(&inner);
        std::thread::Builder::new()
            .name("aurel-index-live".into())
            .spawn(move || {
                let mut last_save = Instant::now();
                loop {
                    let first = match rx.recv_timeout(Duration::from_secs(30)) {
                        Ok(m) => Some(m),
                        Err(RecvTimeoutError::Timeout) => None,
                        Err(RecvTimeoutError::Disconnected) => return,
                    };
                    let Some(inner) = weak.upgrade() else { return };
                    let idx = Index(inner);
                    let mut dirs = HashSet::new();
                    let mut rescan = false;
                    let mut take = |m: Msg, dirs: &mut HashSet<PathBuf>| match m {
                        Msg::Changed(p) => {
                            if let Some(parent) = p.parent() {
                                dirs.insert(parent.to_path_buf());
                            }
                        }
                        Msg::Rescan => rescan = true,
                    };
                    if let Some(m) = first {
                        take(m, &mut dirs);
                        let until = Instant::now() + Duration::from_millis(500);
                        while let Some(left) = until.checked_duration_since(Instant::now()) {
                            match rx.recv_timeout(left) {
                                Ok(m) => take(m, &mut dirs),
                                Err(_) => break,
                            }
                        }
                    }
                    if rescan {
                        idx.rescan();
                    } else if !dirs.is_empty() {
                        if idx.0.scanning.load(Ordering::Relaxed) {
                            idx.0.during_scan.lock().extend(dirs);
                        } else {
                            idx.apply(dirs);
                        }
                    }
                    if idx.0.dirty.load(Ordering::Relaxed) && last_save.elapsed() > Duration::from_secs(60) && !idx.0.scanning.load(Ordering::Relaxed) {
                        idx.save();
                        last_save = Instant::now();
                    }
                }
            })
            .expect("spawn index thread");
        Index(inner)
    }

    fn apply(&self, dirs: HashSet<PathBuf>) {
        let ex = scan::Excludes::new(&self.0.cfg.lock().0);
        let mut tree = self.0.tree.write();
        for d in dirs {
            let mut cur = Some(d.as_path());
            // the folder may be new: refresh the closest ancestor the tree knows
            while let Some(p) = cur {
                let s = p.to_string_lossy();
                if ex.skip_path(&s) {
                    break;
                }
                if scan::refresh_dir(&mut tree, &ex, &s) {
                    break;
                }
                cur = p.parent();
            }
        }
        if tree.fragmented() {
            *tree = tree.compacted();
        }
        self.0.dirty.store(true, Ordering::Relaxed);
    }

    fn save(&self) {
        let Some(file) = &self.0.cache else { return };
        let header = header_of(&self.0.cfg.lock().0);
        let tree = self.0.tree.read();
        if let Some(dir) = file.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        match tree.save(file, &header) {
            Ok(()) => self.0.dirty.store(false, Ordering::Relaxed),
            Err(e) => tracing::warn!("index save failed: {e}"),
        }
    }

    /// Applies settings. Turning the index on loads the cache (when it was built with the same
    /// folders), starts watching and rescans in the background.
    pub fn configure(&self, cfg: Config, enabled: bool) {
        let folders_changed = {
            let mut cur = self.0.cfg.lock();
            if cur.0 == cfg && cur.1 == enabled {
                return;
            }
            let changed = cur.0 != cfg;
            *cur = (cfg.clone(), enabled);
            changed
        };
        self.0.cancel.lock().store(true, Ordering::Relaxed);
        self.0.watchers.lock().clear();
        if !enabled || folders_changed {
            *self.0.tree.write() = Tree::default();
        }
        if !enabled {
            return;
        }
        if self.0.tree.read().is_empty() {
            if let Some(file) = &self.0.cache {
                match Tree::load(file) {
                    Ok((t, h)) if h == header_of(&cfg) => {
                        tracing::info!("index: {} entries from cache", t.len());
                        *self.0.tree.write() = t;
                    }
                    Ok(_) => tracing::info!("index: cache built with other folders, rescanning"),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => tracing::warn!("index cache unreadable: {e}"),
                }
            }
        }
        let mut ws = Vec::new();
        for r in &cfg.roots {
            let tx = self.0.tx.clone();
            let w = notify::recommended_watcher(move |res: notify::Result<notify::Event>| match res {
                Ok(ev) if ev.need_rescan() => {
                    let _ = tx.send(Msg::Rescan);
                }
                Ok(ev) if !matches!(ev.kind, notify::EventKind::Access(_)) => {
                    for p in ev.paths {
                        let _ = tx.send(Msg::Changed(p));
                    }
                }
                Ok(_) => {}
                // the watcher's buffer overflowed: something changed we did not see
                Err(_) => {
                    let _ = tx.send(Msg::Rescan);
                }
            });
            if let Ok(mut w) = w {
                if w.watch(std::path::Path::new(r), RecursiveMode::Recursive).is_ok() {
                    ws.push(w);
                }
            }
        }
        *self.0.watchers.lock() = ws;
        self.rescan();
    }

    /// Starts a full scan in the background (cancels one that is running).
    pub fn rescan(&self) {
        let (cfg, enabled) = self.0.cfg.lock().clone();
        if !enabled {
            return;
        }
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut c = self.0.cancel.lock();
            c.store(true, Ordering::Relaxed);
            *c = cancel.clone();
        }
        let me = self.clone();
        std::thread::Builder::new()
            .name("aurel-index-scan".into())
            .spawn(move || {
                // wait for a cancelled scan to finish
                while me.0.scanning.swap(true, Ordering::AcqRel) {
                    if cancel.load(Ordering::Relaxed) {
                        return;
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                me.0.progress.store(0, Ordering::Relaxed);
                let t0 = Instant::now();
                let tree = scan::scan(&cfg, &cancel, &me.0.progress);
                if !cancel.load(Ordering::Relaxed) {
                    let ms = t0.elapsed().as_millis() as u64;
                    tracing::info!("index: scanned {} entries in {ms} ms", tree.len());
                    *me.0.tree.write() = tree;
                    *me.0.last_scan.lock() = (ms, now_ms());
                    me.0.dirty.store(true, Ordering::Relaxed);
                }
                me.0.scanning.store(false, Ordering::Release);
                let changed: HashSet<PathBuf> = std::mem::take(&mut *me.0.during_scan.lock());
                if !cancel.load(Ordering::Relaxed) {
                    if !changed.is_empty() {
                        me.apply(changed);
                    }
                    me.save();
                }
            })
            .expect("spawn scan thread");
    }

    pub fn status(&self) -> Status {
        let (cfg, enabled) = self.0.cfg.lock().clone();
        let (last_scan_ms, scanned_at) = *self.0.last_scan.lock();
        let scanning = self.0.scanning.load(Ordering::Relaxed);
        Status {
            enabled,
            state: if !enabled {
                "off"
            } else if scanning {
                "scanning"
            } else {
                "ready"
            },
            entries: self.0.tree.read().len(),
            folders_scanned: self.0.progress.load(Ordering::Relaxed),
            roots: cfg.roots,
            excluded: cfg.excluded,
            last_scan_ms,
            scanned_at,
        }
    }

    /// True when the tree has entries (from the cache or a finished scan).
    pub fn ready(&self) -> bool {
        self.0.cfg.lock().1 && !self.0.tree.read().is_empty()
    }

    pub fn search(&self, q: &Query) -> Results {
        query::search(&self.0.tree.read(), q)
    }

    /// Files below `scope` worth reading for a content search; None if the scope is not indexed.
    pub fn content_candidates(&self, scope: Option<&str>) -> Option<Vec<PathBuf>> {
        let tree = self.0.tree.read();
        let mut out = Vec::new();
        let mut visit = |id: u32| {
            let n = tree.nodes[id as usize];
            if !n.dir && n.attrs & (aurel_fs::entry::attr::OFFLINE | aurel_fs::entry::attr::RECALL_ON_DATA_ACCESS) == 0 && content::searchable(tree.lower(id), n.size) {
                out.push(PathBuf::from(tree.path_of(id)));
            }
            true
        };
        match scope {
            Some(s) => tree.descendants(tree.find(s)?, &mut visit),
            None => {
                if tree.roots.is_empty() {
                    return None;
                }
                for (_, r) in &tree.roots {
                    tree.descendants(*r, &mut visit);
                }
            }
        }
        Some(out)
    }
}

/// Files below `dir` for a content search outside the index (bounded walk, links not followed).
pub fn walk_candidates(dir: &std::path::Path, limit: usize, cancel: &AtomicBool) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        if cancel.load(Ordering::Relaxed) || out.len() >= limit {
            break;
        }
        let Ok(entries) = aurel_fs::enumerate::read_dir_all(&d) else { continue };
        for e in entries {
            let p = d.join(&e.name);
            if e.is_dir {
                if e.link == 0 {
                    stack.push(p);
                }
            } else if e.attrs & (aurel_fs::entry::attr::OFFLINE | aurel_fs::entry::attr::RECALL_ON_DATA_ACCESS) == 0 && content::searchable(&e.name.to_lowercase(), e.size) {
                out.push(p);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests;

/// Name search by walking `dir` (for folders outside the index): bounded by `max_visit` entries
/// and a time limit; links are not followed.
pub fn live_search(dir: &std::path::Path, q: &Query, cancel: &AtomicBool, max_visit: usize, limit: Duration) -> (Results, bool) {
    let m = query::Matcher::new(q);
    let deadline = Instant::now() + limit;
    let mut hits = Vec::new();
    let mut visited = 0usize;
    let mut complete = true;
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        if cancel.load(Ordering::Relaxed) || visited >= max_visit || Instant::now() > deadline {
            complete = false;
            break;
        }
        let Ok(entries) = aurel_fs::enumerate::read_dir_all(&d) else { continue };
        let parent = aurel_fs::path::display_string(&d);
        for e in entries {
            visited += 1;
            if m.matches(&e.name.to_lowercase(), e.is_dir, e.size, e.modified) {
                hits.push(Hit { parent: parent.clone(), is_dir: e.is_dir, size: if e.is_dir { -1 } else { e.size as i64 }, modified: e.modified, attributes: e.attrs, name: e.name.clone() });
            }
            if e.is_dir && e.link == 0 {
                stack.push(d.join(&e.name));
            }
        }
    }
    let total = hits.len();
    query::sort_hits(&mut hits, q.sort);
    hits.truncate(q.max_results.max(1));
    (Results { items: hits, total, covered: true }, complete)
}
