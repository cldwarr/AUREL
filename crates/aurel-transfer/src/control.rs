use parking_lot::{Condvar, Mutex};
use std::sync::atomic::{AtomicBool, Ordering};

/// Pause / resume / cancel handle shared between the UI and a running job.
#[derive(Default)]
pub struct Control {
    cancelled: AtomicBool,
    paused: Mutex<bool>,
    cv: Condvar,
}

impl Control {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        // wake a paused worker so it can observe the cancellation
        let mut p = self.paused.lock();
        *p = false;
        self.cv.notify_all();
    }
    pub fn pause(&self) {
        *self.paused.lock() = true;
    }
    pub fn resume(&self) {
        let mut p = self.paused.lock();
        *p = false;
        self.cv.notify_all();
    }
    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }
    pub fn is_paused(&self) -> bool {
        *self.paused.lock()
    }
    pub fn cancel_flag(&self) -> &AtomicBool {
        &self.cancelled
    }
    /// Blocks while paused. Returns `true` if the job was cancelled.
    pub fn checkpoint(&self) -> bool {
        let mut p = self.paused.lock();
        while *p && !self.is_cancelled() {
            self.cv.wait(&mut p);
        }
        self.is_cancelled()
    }
}
