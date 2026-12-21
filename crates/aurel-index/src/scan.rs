//! Building the tree: a parallel scan of the roots (workers enumerate folders, one builder
//! thread inserts nodes) and the one-folder refresh used for live updates.

use crate::tree::{join, norm, Tree};
use aurel_fs::entry::{Entry, LinkKind};
use aurel_fs::enumerate::read_dir_all;
use parking_lot::{Condvar, Mutex};
use std::collections::{HashSet, VecDeque};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;

/// What to index and what to leave out.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Config {
    pub roots: Vec<String>,
    /// Folders (full paths) that are not indexed, nor anything below them.
    pub excluded: Vec<String>,
}

pub(crate) struct Excludes(HashSet<String>);

impl Excludes {
    pub fn new(cfg: &Config) -> Self {
        Excludes(cfg.excluded.iter().map(|e| norm(e)).collect())
    }
    pub fn skip(&self, path: &str, name: &str) -> bool {
        // never useful and often unreadable
        name.eq_ignore_ascii_case("$Recycle.Bin") || name.eq_ignore_ascii_case("System Volume Information") || self.0.contains(&norm(path))
    }
    pub fn skip_path(&self, path: &str) -> bool {
        let n = norm(path);
        self.0.iter().any(|e| n == *e || (n.starts_with(e.as_str()) && n.as_bytes().get(e.len()) == Some(&b'\\')))
    }
}

/// Descend into this entry? Links are indexed but never followed (no cycles, no double counting).
fn descend(e: &Entry) -> bool {
    // cloud placeholders (OneDrive) are reparse points too, but they are ordinary folders
    e.is_dir && e.link == LinkKind::None as u8
}

/// Scans every root from scratch. `progress` counts folders read.
pub fn scan(cfg: &Config, cancel: &AtomicBool, progress: &AtomicUsize) -> Tree {
    let ex = Excludes::new(cfg);
    let mut tree = Tree::default();
    struct Shared {
        queue: VecDeque<(u32, String)>,
        busy: usize,
        done: bool,
    }
    let shared = Mutex::new(Shared { queue: VecDeque::new(), busy: 0, done: false });
    let cv = Condvar::new();
    for r in &cfg.roots {
        let p = Path::new(r);
        let Ok(md) = std::fs::metadata(p) else { continue };
        if !md.is_dir() || ex.skip_path(r) {
            continue;
        }
        let modified = md.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64).unwrap_or(0);
        let id = tree.add_root(r, modified);
        shared.lock().queue.push_back((id, r.clone()));
    }
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 8);
    let (tx, rx) = mpsc::sync_channel::<(u32, String, Vec<Entry>)>(256);
    std::thread::scope(|s| {
        for _ in 0..threads {
            let tx = tx.clone();
            let (shared, cv) = (&shared, &cv);
            s.spawn(move || loop {
                let job = {
                    let mut g = shared.lock();
                    loop {
                        if g.done || cancel.load(Ordering::Relaxed) {
                            return;
                        }
                        if let Some(j) = g.queue.pop_front() {
                            g.busy += 1;
                            break j;
                        }
                        cv.wait(&mut g);
                    }
                };
                let entries = read_dir_all(Path::new(&job.1)).unwrap_or_default();
                progress.fetch_add(1, Ordering::Relaxed);
                if tx.send((job.0, job.1, entries)).is_err() {
                    return;
                }
            });
        }
        drop(tx);
        // builder: owns the tree, hands out sub-folders, decides when everything is read
        loop {
            {
                let g = shared.lock();
                if g.queue.is_empty() && g.busy == 0 {
                    break;
                }
            }
            if cancel.load(Ordering::Relaxed) {
                break;
            }
            let Ok((parent, dir, entries)) = rx.recv_timeout(std::time::Duration::from_millis(200)) else { continue };
            let mut jobs = Vec::new();
            for e in &entries {
                let id = tree.add_entry(parent, e);
                if descend(e) {
                    let path = join(&dir, &e.name);
                    if !ex.skip(&path, &e.name) {
                        jobs.push((id, path));
                    }
                }
            }
            let mut g = shared.lock();
            g.busy -= 1;
            g.queue.extend(jobs);
            cv.notify_all();
        }
        shared.lock().done = true;
        cv.notify_all();
        // drain so no worker blocks on a full channel
        while rx.recv().is_ok() {}
    });
    tree
}

/// Re-reads one folder and reconciles its children (new sub-folders are scanned completely).
/// Returns false if the folder is not in the tree.
pub(crate) fn refresh_dir(tree: &mut Tree, ex: &Excludes, path: &str) -> bool {
    let Some(id) = tree.find(path) else { return false };
    if !tree.nodes[id as usize].dir {
        return false;
    }
    let dir = tree.path_of(id);
    let entries = match read_dir_all(Path::new(&dir)) {
        Ok(e) => e,
        Err(_) if !Path::new(&dir).exists() => {
            if tree.nodes[id as usize].parent != crate::tree::NONE {
                tree.remove_subtree(id);
            }
            return true;
        }
        Err(_) => return true,
    };
    let mut seen = HashSet::with_capacity(entries.len());
    for e in &entries {
        let lower = e.name.to_lowercase();
        match tree.child_named(id, &lower) {
            Some(c) if tree.nodes[c as usize].dir == e.is_dir => tree.update(c, e),
            other => {
                if let Some(c) = other {
                    tree.remove_subtree(c);
                }
                let c = tree.add_entry(id, e);
                let p = join(&dir, &e.name);
                if descend(e) && !ex.skip(&p, &e.name) {
                    scan_into(tree, ex, c, &p, 0);
                }
            }
        }
        seen.insert(lower);
    }
    let gone: Vec<u32> = tree.children.get(&id).map(|k| k.iter().copied().filter(|&c| !seen.contains(tree.lower(c))).collect()).unwrap_or_default();
    for c in gone {
        tree.remove_subtree(c);
    }
    true
}

/// Sequential recursive scan below an existing node (small subtrees during live updates).
fn scan_into(tree: &mut Tree, ex: &Excludes, id: u32, dir: &str, depth: usize) {
    if depth > 256 {
        return;
    }
    let Ok(entries) = read_dir_all(Path::new(dir)) else { return };
    for e in &entries {
        let c = tree.add_entry(id, e);
        let p = join(dir, &e.name);
        if descend(e) && !ex.skip(&p, &e.name) {
            scan_into(tree, ex, c, &p, depth + 1);
        }
    }
}
