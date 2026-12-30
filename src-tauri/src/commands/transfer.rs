use crate::state::{AppState, Pending, PendingQuestion};
use aurel_fs::FsError;
use aurel_transfer::{
    Conflict, ConflictChoice, ConflictDecision, Delegate, ErrorChoice, JobId, JobInfo, OpKind, Progress, TransferRequest,
};
use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::mpsc::channel;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};

struct UiDelegate {
    app: AppHandle,
    job: JobId,
    pending: Arc<Pending>,
}

impl UiDelegate {
    /// Emits a question and blocks the worker until the UI answers (or the job is cancelled).
    fn ask(&self, event: &str, payload: serde_json::Value) -> Option<serde_json::Value> {
        let id = self.pending.next.fetch_add(1, Ordering::SeqCst) + 1;
        let (tx, rx) = channel();
        self.pending.map.lock().insert(id, PendingQuestion { job: self.job, tx });
        let _ = self.app.emit(event, serde_json::json!({ "job": self.job, "id": id, "data": payload }));
        let answer = rx.recv().ok();
        self.pending.map.lock().remove(&id);
        answer
    }
}

impl Delegate for UiDelegate {
    fn on_conflict(&self, conflict: &Conflict) -> ConflictDecision {
        self.ask("transfer-conflict", serde_json::to_value(conflict).unwrap_or_default())
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or(ConflictDecision { choice: ConflictChoice::Skip, apply_to_all: false })
    }
    fn on_error(&self, error: &FsError) -> ErrorChoice {
        self.ask("transfer-error", serde_json::to_value(error).unwrap_or_default())
            .and_then(|v| serde_json::from_value(v).ok())
            .unwrap_or(ErrorChoice::Skip)
    }
    fn on_progress(&self, progress: &Progress) {
        let _ = self.app.emit("transfer-progress", serde_json::json!({ "job": self.job, "progress": progress }));
    }
}

#[tauri::command]
pub fn transfer_start(app: AppHandle, state: State<'_, AppState>, op: OpKind, sources: Vec<String>, dest: String) -> JobId {
    submit(app, &state, op, sources, dest, |_| {})
}

pub(super) fn submit(app: AppHandle, state: &AppState, op: OpKind, sources: Vec<String>, dest: String,
    done: impl FnOnce(bool) + Send + 'static) -> JobId {
    let req = TransferRequest { op, sources: sources.into_iter().map(PathBuf::from).collect(), dest_dir: PathBuf::from(dest) };
    let pending = state.pending.clone();
    let app2 = app.clone();
    let info = serde_json::json!({ "op": op, "count": req.sources.len(), "dest": aurel_fs::path::display_string(&req.dest_dir) });
    let id = state.transfers.submit(
        req,
        |job| {
            let _ = app.emit("transfer-started", serde_json::json!({ "job": job, "info": info }));
            Arc::new(UiDelegate { app: app.clone(), job, pending }) as Arc<dyn Delegate>
        },
        move |job, report| {
            let _ = app2.emit("transfer-done", serde_json::json!({ "job": job, "report": report }));
            done(!report.cancelled && report.errors.is_empty() && report.completed > 0);
        },
    );
    id
}

#[tauri::command]
pub fn transfer_answer(app: AppHandle, state: State<'_, AppState>, id: u64, answer: serde_json::Value) {
    if let Some(q) = state.pending.map.lock().remove(&id) {
        let _ = q.tx.send(answer);
        let _ = app.emit("transfer-answered", id);
    }
}

#[tauri::command]
pub fn transfer_pause(state: State<'_, AppState>, job: JobId) -> bool {
    state.transfers.pause(job)
}

#[tauri::command]
pub fn transfer_resume(state: State<'_, AppState>, job: JobId) -> bool {
    state.transfers.resume(job)
}

#[tauri::command]
pub fn transfer_cancel(state: State<'_, AppState>, job: JobId) -> bool {
    let ok = state.transfers.cancel(job);
    // unblock a worker waiting for an answer
    state.pending.map.lock().retain(|_, q| q.job != job);
    ok
}

#[tauri::command]
pub fn transfer_list(state: State<'_, AppState>) -> Vec<JobInfo> {
    state.transfers.list()
}
