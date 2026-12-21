//! Directory change notifications (ReadDirectoryChangesW via `notify`), debounced and
//! delivered to the UI as `fs-changed` events. Only visible folders are watched.

use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use parking_lot::Mutex;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

pub struct Watchers {
    inner: Mutex<HashMap<String, (String, RecommendedWatcher)>>,
    tx: Sender<String>,
}

impl Watchers {
    pub fn new(app: AppHandle) -> Self {
        let (tx, rx) = channel::<String>();
        std::thread::Builder::new()
            .name("aurel-watch".into())
            .spawn(move || loop {
                let Ok(first) = rx.recv() else { break };
                let mut dirty = HashSet::from([first]);
                // coalesce bursts (e.g. extracting an archive) into one refresh, but show a long one as it goes
                let started = Instant::now();
                while started.elapsed() < Duration::from_secs(1) {
                    match rx.recv_timeout(Duration::from_millis(150)) {
                        Ok(d) => {
                            dirty.insert(d);
                        }
                        Err(RecvTimeoutError::Timeout) => break,
                        Err(RecvTimeoutError::Disconnected) => return,
                    }
                }
                for d in dirty {
                    let _ = app.emit("fs-changed", serde_json::json!({ "path": d }));
                }
            })
            .expect("spawn watcher thread");
        Self { inner: Mutex::new(HashMap::new()), tx }
    }

    pub fn watch(&self, key: String, dir: String) {
        let mut map = self.inner.lock();
        if map.get(&key).is_some_and(|(d, _)| d.eq_ignore_ascii_case(&dir)) {
            return;
        }
        map.remove(&key);
        let tx = self.tx.clone();
        let d2 = dir.clone();
        let watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
            if let Ok(ev) = res {
                if !matches!(ev.kind, EventKind::Access(_)) {
                    let _ = tx.send(d2.clone());
                }
            }
        });
        if let Ok(mut w) = watcher {
            if w.watch(&PathBuf::from(&dir), RecursiveMode::NonRecursive).is_ok() {
                map.insert(key, (dir, w));
            }
        }
    }

    pub fn unwatch(&self, key: &str) {
        self.inner.lock().remove(key);
    }

    /// Drops every watch of a closed window (keys are `label:pane`).
    pub fn unwatch_window(&self, label: &str) {
        let prefix = format!("{label}:");
        self.inner.lock().retain(|k, _| !k.starts_with(&prefix));
    }
}
