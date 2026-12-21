use aurel_transfer::TransferQueue;
use aurel_win::com::StaPool;
use aurel_win::icons::ImageCache;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64};
use std::sync::mpsc::Sender;
use std::sync::Arc;

/// A question sent to the UI that a worker thread is blocked on.
pub struct PendingQuestion {
    pub job: u64,
    pub tx: Sender<serde_json::Value>,
}

#[derive(Default)]
pub struct Pending {
    pub next: AtomicU64,
    pub map: Mutex<HashMap<u64, PendingQuestion>>,
}

pub struct AppState {
    /// Shell operations (recycle bin, clipboard, launching).
    pub shell: StaPool,
    /// Icon and thumbnail extraction.
    pub thumbs: Arc<StaPool>,
    pub images: Arc<ImageCache>,
    /// Thumbnails kept between launches.
    pub disk: Arc<crate::diskcache::DiskCache>,
    pub transfers: TransferQueue,
    pub pending: Arc<Pending>,
    /// Cancellation flags of background jobs (folder size, hashing, search).
    pub jobs: Mutex<HashMap<u64, Arc<AtomicBool>>>,
    pub watchers: crate::watch::Watchers,
    pub window_seq: AtomicU64,
    /// AUREL's own search index.
    pub index: aurel_index::Index,
    /// Windows Search queries (an STA thread of their own, so a slow query never blocks the shell pool).
    pub shell_search: Arc<StaPool>,
}
