use crate::control::Control;
use crate::engine::{run, Delegate, OpKind, Report, TransferRequest};
use parking_lot::Mutex;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

pub type JobId = u64;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum JobState {
    Running,
    Paused,
    Finished,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JobInfo {
    pub id: JobId,
    pub op: OpKind,
    pub sources: usize,
    pub dest: String,
    pub state: JobState,
}

struct Job {
    info: JobInfo,
    control: Arc<Control>,
}

/// Runs transfers concurrently (one worker thread each) and lets the UI pause / resume /
/// cancel them by id.
#[derive(Clone, Default)]
pub struct TransferQueue {
    jobs: Arc<Mutex<HashMap<JobId, Job>>>,
    next: Arc<AtomicU64>,
}

impl TransferQueue {
    pub fn new() -> Self {
        Self::default()
    }

    /// Starts a job. `make_delegate` receives the job id before the worker starts, so every
    /// callback can be attributed to its job.
    pub fn submit(
        &self,
        req: TransferRequest,
        make_delegate: impl FnOnce(JobId) -> Arc<dyn Delegate>,
        on_finish: impl FnOnce(JobId, Report) + Send + 'static,
    ) -> JobId {
        let id = self.next.fetch_add(1, Ordering::SeqCst) + 1;
        let delegate = make_delegate(id);
        let control = Arc::new(Control::new());
        self.jobs.lock().insert(
            id,
            Job {
                info: JobInfo {
                    id,
                    op: req.op,
                    sources: req.sources.len(),
                    dest: aurel_fs::path::display_string(&req.dest_dir),
                    state: JobState::Running,
                },
                control: control.clone(),
            },
        );
        let jobs = self.jobs.clone();
        std::thread::Builder::new()
            .name(format!("aurel-transfer-{id}"))
            .spawn(move || {
                let report = run(&req, &control, delegate.as_ref());
                jobs.lock().remove(&id);
                on_finish(id, report);
            })
            .expect("spawn transfer worker");
        id
    }

    fn with(&self, id: JobId, f: impl FnOnce(&mut Job)) -> bool {
        match self.jobs.lock().get_mut(&id) {
            Some(j) => {
                f(j);
                true
            }
            None => false,
        }
    }

    pub fn pause(&self, id: JobId) -> bool {
        self.with(id, |j| {
            j.control.pause();
            j.info.state = JobState::Paused;
        })
    }
    pub fn resume(&self, id: JobId) -> bool {
        self.with(id, |j| {
            j.control.resume();
            j.info.state = JobState::Running;
        })
    }
    pub fn cancel(&self, id: JobId) -> bool {
        self.with(id, |j| j.control.cancel())
    }
    pub fn cancel_all(&self) {
        for j in self.jobs.lock().values() {
            j.control.cancel();
        }
    }
    pub fn list(&self) -> Vec<JobInfo> {
        let mut v: Vec<_> = self.jobs.lock().values().map(|j| j.info.clone()).collect();
        v.sort_by_key(|j| j.id);
        v
    }
}
