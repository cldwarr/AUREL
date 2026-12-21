use crate::control::Control;
use aurel_fs::entry::attr;
use aurel_fs::enumerate::read_dir_all;
use aurel_fs::ops::{copy_name, move_no_replace, unique_name};
use aurel_fs::path::{display_string, is_within, same_path, to_extended, volume_root};
use aurel_fs::{ErrorKind, FsError};
use serde::{Deserialize, Serialize};
use std::fs;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use windows::core::PCWSTR;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::Storage::FileSystem::{
    CopyFileExW, MoveFileExW, LPPROGRESS_ROUTINE_CALLBACK_REASON, MOVEFILE_REPLACE_EXISTING,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OpKind {
    Copy,
    Move,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransferRequest {
    pub op: OpKind,
    pub sources: Vec<PathBuf>,
    pub dest_dir: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
pub struct Conflict {
    pub source: String,
    pub target: String,
    pub name: String,
    pub is_dir: bool,
    pub source_size: u64,
    pub source_modified: i64,
    pub target_size: u64,
    pub target_modified: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ConflictChoice {
    Replace,
    Skip,
    KeepBoth,
    /// Replace only if the source is newer, otherwise skip.
    ReplaceIfNewer,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictDecision {
    pub choice: ConflictChoice,
    pub apply_to_all: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ErrorChoice {
    Retry,
    Skip,
    SkipAll,
    Abort,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Phase {
    Preparing,
    Running,
    Paused,
    Done,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub phase: Phase,
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub items_done: u64,
    pub items_total: u64,
    pub current: String,
    pub bytes_per_sec: f64,
    pub eta_secs: Option<f64>,
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub completed: u64,
    pub skipped: u64,
    pub errors: Vec<FsError>,
    pub cancelled: bool,
    /// Final paths of the top-level items (for selecting them after paste).
    pub created: Vec<String>,
}

/// Callbacks into the host (UI). Implementations may block (e.g. while asking the user).
pub trait Delegate: Send + Sync {
    fn on_conflict(&self, conflict: &Conflict) -> ConflictDecision;
    fn on_error(&self, error: &FsError) -> ErrorChoice;
    fn on_progress(&self, progress: &Progress);
}

const PARTIAL_SUFFIX: &str = ".aurel-partial";

struct Ctx<'a> {
    op: OpKind,
    ctrl: &'a Control,
    delegate: &'a dyn Delegate,
    conflict_all: Option<ConflictChoice>,
    skip_all_errors: bool,
    report: Report,
    bytes_done: u64,
    bytes_total: u64,
    items_done: u64,
    items_total: u64,
    current: String,
    started: Instant,
    last_emit: Instant,
    speed: f64,
    last_bytes: u64,
    last_sample: Instant,
}

enum Flow {
    Abort,
}

impl Ctx<'_> {
    fn emit(&mut self, force: bool) {
        let now = Instant::now();
        if !force && now.duration_since(self.last_emit) < Duration::from_millis(80) {
            return;
        }
        let dt = now.duration_since(self.last_sample).as_secs_f64();
        if dt >= 0.25 {
            let inst = (self.bytes_done - self.last_bytes.min(self.bytes_done)) as f64 / dt;
            self.speed = if self.speed == 0.0 { inst } else { self.speed * 0.7 + inst * 0.3 };
            self.last_bytes = self.bytes_done;
            self.last_sample = now;
        }
        self.last_emit = now;
        let remaining = self.bytes_total.saturating_sub(self.bytes_done) as f64;
        let eta = (self.speed > 1.0 && self.started.elapsed() > Duration::from_millis(800)).then(|| remaining / self.speed);
        self.delegate.on_progress(&Progress {
            phase: if self.ctrl.is_paused() { Phase::Paused } else { Phase::Running },
            bytes_done: self.bytes_done,
            bytes_total: self.bytes_total,
            items_done: self.items_done,
            items_total: self.items_total,
            current: self.current.clone(),
            bytes_per_sec: self.speed,
            eta_secs: eta,
        });
    }

    /// Runs `f`, asking the delegate what to do on failure. `Ok(true)` = done, `Ok(false)` = skipped.
    fn attempt(&mut self, mut f: impl FnMut(&mut Self) -> Result<(), FsError>) -> Result<bool, Flow> {
        loop {
            if self.ctrl.checkpoint() {
                return Err(Flow::Abort);
            }
            match f(self) {
                Ok(()) => return Ok(true),
                Err(e) if e.kind == ErrorKind::Cancelled || self.ctrl.is_cancelled() => return Err(Flow::Abort),
                Err(e) => {
                    let choice = if self.skip_all_errors { ErrorChoice::Skip } else { self.delegate.on_error(&e) };
                    match choice {
                        ErrorChoice::Retry => continue,
                        ErrorChoice::Skip | ErrorChoice::SkipAll => {
                            if choice == ErrorChoice::SkipAll {
                                self.skip_all_errors = true;
                            }
                            self.report.errors.push(e);
                            return Ok(false);
                        }
                        ErrorChoice::Abort => {
                            self.report.errors.push(e);
                            return Err(Flow::Abort);
                        }
                    }
                }
            }
        }
    }

    fn decide(&mut self, c: &Conflict) -> ConflictChoice {
        if let Some(all) = self.conflict_all {
            return all;
        }
        let d = self.delegate.on_conflict(c);
        if d.apply_to_all {
            self.conflict_all = Some(d.choice);
        }
        d.choice
    }
}

fn wide(p: &Path) -> Vec<u16> {
    p.as_os_str().encode_wide().chain(Some(0)).collect()
}

fn win_err(e: windows::core::Error, p: &Path) -> FsError {
    FsError::win32(e.code().0 as u32 & 0xFFFF, p)
}

/// Total bytes and item count below `p` (not following links).
fn measure(p: &Path, ctrl: &Control) -> (u64, u64) {
    let Ok(md) = fs::symlink_metadata(p) else { return (0, 1) };
    if !md.is_dir() || md.file_type().is_symlink() {
        return (md.file_size(), 1);
    }
    let mut stack = vec![p.to_path_buf()];
    let (mut bytes, mut items) = (0u64, 1u64);
    while let Some(d) = stack.pop() {
        if ctrl.is_cancelled() {
            break;
        }
        if let Ok(list) = read_dir_all(&d) {
            for e in list {
                items += 1;
                if e.is_dir {
                    if e.link == 0 {
                        stack.push(d.join(&e.name));
                    }
                } else {
                    bytes += e.size;
                }
            }
        }
    }
    (bytes, items)
}

/// Executes one transfer request synchronously on the calling thread.
pub fn run(req: &TransferRequest, ctrl: &Control, delegate: &dyn Delegate) -> Report {
    let now = Instant::now();
    let mut ctx = Ctx {
        op: req.op,
        ctrl,
        delegate,
        conflict_all: None,
        skip_all_errors: false,
        report: Report::default(),
        bytes_done: 0,
        bytes_total: 0,
        items_done: 0,
        items_total: 0,
        current: String::new(),
        started: now,
        last_emit: now - Duration::from_secs(1),
        speed: 0.0,
        last_bytes: 0,
        last_sample: now,
    };

    delegate.on_progress(&Progress {
        phase: Phase::Preparing,
        bytes_done: 0,
        bytes_total: 0,
        items_done: 0,
        items_total: req.sources.len() as u64,
        current: String::new(),
        bytes_per_sec: 0.0,
        eta_secs: None,
    });

    let dest = match to_extended(&req.dest_dir) {
        Ok(d) if d.is_dir() => d,
        Ok(_) => {
            ctx.report.errors.push(FsError::new(ErrorKind::NotFound, "The destination folder doesn't exist.").with_path(&req.dest_dir));
            return ctx.report;
        }
        Err(e) => {
            ctx.report.errors.push(e);
            return ctx.report;
        }
    };

    // Validate and measure.
    let mut sources = Vec::new();
    for s in &req.sources {
        let ext = match to_extended(s) {
            Ok(p) => p,
            Err(e) => {
                ctx.report.errors.push(e);
                continue;
            }
        };
        if ext.is_dir() && is_within(&dest, &ext) {
            ctx.report.errors.push(
                FsError::new(ErrorKind::Unsupported, "The destination folder is inside the source folder.").with_path(s),
            );
            continue;
        }
        if req.op == OpKind::Move {
            if let Err(e) = aurel_fs::policy::check_destructive(s) {
                ctx.report.errors.push(e);
                continue;
            }
            if ext.parent().is_some_and(|p| same_path(p, &dest)) {
                ctx.report.skipped += 1; // moving into its own folder is a no-op
                continue;
            }
        }
        let (b, n) = measure(&ext, ctrl);
        ctx.bytes_total += b;
        ctx.items_total += n;
        sources.push(ext);
    }
    ctx.emit(true);

    let same_volume = |src: &Path| volume_root(src) == volume_root(&dest);
    for src in sources {
        if ctrl.is_cancelled() {
            break;
        }
        let name = src.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let auto_copy = req.op == OpKind::Copy && src.parent().is_some_and(|p| same_path(p, &dest));
        let target_name = if auto_copy {
            match copy_name(&dest, &name) {
                Ok(n) => n,
                Err(e) => {
                    ctx.report.errors.push(e);
                    continue;
                }
            }
        } else {
            name
        };
        let target = dest.join(&target_name);
        let sv = same_volume(&src);
        match transfer_item(&mut ctx, &src, &target, sv, true) {
            Ok(Some(final_path)) => ctx.report.created.push(display_string(&final_path)),
            Ok(None) => {}
            Err(Flow::Abort) => break,
        }
    }
    ctx.report.cancelled = ctrl.is_cancelled();
    ctx.current.clear();
    ctx.emit(true);
    delegate.on_progress(&Progress {
        phase: Phase::Done,
        bytes_done: ctx.bytes_done,
        bytes_total: ctx.bytes_total,
        items_done: ctx.items_done,
        items_total: ctx.items_total,
        current: String::new(),
        bytes_per_sec: ctx.speed,
        eta_secs: Some(0.0),
    });
    ctx.report
}

fn conflict_for(src: &Path, target: &Path, smd: &fs::Metadata, tmd: &fs::Metadata) -> Conflict {
    Conflict {
        source: display_string(src),
        target: display_string(target),
        name: target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        is_dir: smd.is_dir(),
        source_size: smd.file_size(),
        source_modified: aurel_fs::entry::filetime_to_unix_ms(smd.last_write_time()),
        target_size: tmd.file_size(),
        target_modified: aurel_fs::entry::filetime_to_unix_ms(tmd.last_write_time()),
    }
}

/// Returns the final path of the item (None if skipped).
fn transfer_item(ctx: &mut Ctx, src: &Path, target: &Path, same_volume: bool, top: bool) -> Result<Option<PathBuf>, Flow> {
    let smd = match fs::symlink_metadata(src) {
        Ok(m) => m,
        Err(e) => {
            ctx.report.errors.push(FsError::io(e, src));
            ctx.items_done += 1;
            return Ok(None);
        }
    };
    ctx.current = display_string(src);
    ctx.emit(false);
    let is_link = smd.file_type().is_symlink();
    let is_dir = smd.is_dir() || (is_link && smd.file_attributes() & attr::DIRECTORY != 0);

    if same_path(src, target) {
        ctx.report.skipped += 1;
        return Ok(None);
    }

    // Fast path: same-volume move is an atomic rename (directories included).
    if ctx.op == OpKind::Move && same_volume && fs::symlink_metadata(target).is_err() {
        let (bytes, items) = if is_dir && !is_link { measure(src, ctx.ctrl) } else { (smd.file_size(), 1) };
        let done = ctx.attempt(|_| move_no_replace(src, target).map_err(|e| FsError::io(e, src)))?;
        if done {
            ctx.bytes_done += bytes;
            ctx.items_done += items;
            ctx.report.completed += 1;
            ctx.emit(false);
            return Ok(Some(target.to_path_buf()));
        }
        return Ok(None);
    }

    if is_dir && !(is_link && !top) {
        return transfer_dir(ctx, src, target, same_volume, &smd);
    }
    if is_dir && is_link {
        // Nested directory link: copying would follow it (cycles, duplicates). Report and skip.
        ctx.report.errors.push(
            FsError::new(ErrorKind::Unsupported, "Links to folders inside a copied folder are skipped.").with_path(src),
        );
        ctx.items_done += 1;
        return Ok(None);
    }
    transfer_file(ctx, src, target, same_volume, &smd)
}

fn transfer_dir(ctx: &mut Ctx, src: &Path, target: &Path, same_volume: bool, smd: &fs::Metadata) -> Result<Option<PathBuf>, Flow> {
    let mut target = target.to_path_buf();
    match fs::symlink_metadata(&target) {
        Ok(tmd) if tmd.is_dir() => {} // merge into the existing folder; files inside still raise conflicts
        Ok(tmd) => {
            let c = conflict_for(src, &target, smd, &tmd);
            match ctx.decide(&c) {
                ConflictChoice::Skip | ConflictChoice::ReplaceIfNewer => {
                    ctx.report.skipped += 1;
                    return Ok(None);
                }
                ConflictChoice::KeepBoth => {
                    let parent = target.parent().unwrap().to_path_buf();
                    let name = target.file_name().unwrap().to_string_lossy().into_owned();
                    match unique_name(&parent, &name) {
                        Ok(n) => target = parent.join(n),
                        Err(e) => {
                            ctx.report.errors.push(e);
                            return Ok(None);
                        }
                    }
                }
                ConflictChoice::Replace => {
                    let t = target.clone();
                    if !ctx.attempt(|_| fs::remove_file(&t).map_err(|e| FsError::io(e, &t)))? {
                        return Ok(None);
                    }
                }
            }
        }
        Err(_) => {}
    }
    if !target.is_dir() {
        let t = target.clone();
        if !ctx.attempt(|_| fs::create_dir(&t).map_err(|e| FsError::io(e, &t)))? {
            return Ok(None);
        }
    }
    let children = match read_dir_all(src) {
        Ok(c) => c,
        Err(e) => {
            ctx.report.errors.push(e);
            return Ok(None);
        }
    };
    let errors_before = ctx.report.errors.len();
    let skipped_before = ctx.report.skipped;
    for child in children {
        if ctx.ctrl.is_cancelled() {
            return Err(Flow::Abort);
        }
        transfer_item(ctx, &src.join(&child.name), &target.join(&child.name), same_volume, false)?;
    }
    // copy folder attributes (hidden/readonly) best-effort
    let _ = aurel_fs::ops::set_attributes(
        &target,
        Some(smd.file_attributes() & attr::READONLY != 0),
        Some(smd.file_attributes() & attr::HIDDEN != 0),
    );
    ctx.items_done += 1;
    if ctx.op == OpKind::Move && ctx.report.errors.len() == errors_before && ctx.report.skipped == skipped_before {
        let _ = fs::remove_dir(src); // only succeeds if everything moved out
    }
    ctx.report.completed += 1;
    Ok(Some(target))
}

fn transfer_file(ctx: &mut Ctx, src: &Path, target: &Path, same_volume: bool, smd: &fs::Metadata) -> Result<Option<PathBuf>, Flow> {
    let size = smd.file_size();
    let mut target = target.to_path_buf();
    let mut replace = false;
    if let Ok(tmd) = fs::symlink_metadata(&target) {
        let c = conflict_for(src, &target, smd, &tmd);
        let choice = match ctx.decide(&c) {
            ConflictChoice::ReplaceIfNewer if c.source_modified > c.target_modified => ConflictChoice::Replace,
            ConflictChoice::ReplaceIfNewer => ConflictChoice::Skip,
            other => other,
        };
        match choice {
            ConflictChoice::Skip | ConflictChoice::ReplaceIfNewer => {
                ctx.bytes_done += size;
                ctx.items_done += 1;
                ctx.report.skipped += 1;
                return Ok(None);
            }
            ConflictChoice::KeepBoth => {
                let parent = target.parent().unwrap().to_path_buf();
                let name = target.file_name().unwrap().to_string_lossy().into_owned();
                match unique_name(&parent, &name) {
                    Ok(n) => target = parent.join(n),
                    Err(e) => {
                        ctx.report.errors.push(e);
                        return Ok(None);
                    }
                }
            }
            ConflictChoice::Replace => {
                if tmd.is_dir() {
                    ctx.report.errors.push(
                        FsError::new(ErrorKind::AlreadyExists, "A folder with this name already exists.").with_path(&target),
                    );
                    return Ok(None);
                }
                replace = true;
            }
        }
    }

    if ctx.op == OpKind::Move && same_volume {
        let (s, t) = (wide(src), wide(&target));
        let flags = if replace { MOVEFILE_REPLACE_EXISTING } else { Default::default() };
        let done = ctx.attempt(|_| unsafe { MoveFileExW(PCWSTR(s.as_ptr()), PCWSTR(t.as_ptr()), flags) }.map_err(|e| win_err(e, src)))?;
        if done {
            ctx.bytes_done += size;
            ctx.items_done += 1;
            ctx.report.completed += 1;
            return Ok(Some(target));
        }
        return Ok(None);
    }

    let base = ctx.bytes_done;
    let done = ctx.attempt(|ctx| {
        ctx.bytes_done = base;
        copy_file_atomic(ctx, src, &target, replace, smd.file_type().is_symlink())
    })?;
    if !done {
        ctx.bytes_done = base + size;
        ctx.items_done += 1;
        return Ok(None);
    }
    ctx.bytes_done = base + size;
    ctx.items_done += 1;
    if ctx.op == OpKind::Move {
        let s = src.to_path_buf();
        ctx.attempt(|_| {
            fs::remove_file(&s).or_else(|e| {
                // read-only source: clear the flag and retry
                if e.kind() == std::io::ErrorKind::PermissionDenied {
                    let _ = aurel_fs::ops::set_attributes(&s, Some(false), None);
                    fs::remove_file(&s)
                } else {
                    Err(e)
                }
            })
            .map_err(|e| FsError::io(e, &s))
        })?;
    }
    ctx.report.completed += 1;
    ctx.emit(false);
    Ok(Some(target))
}

struct CopyCb<'a, 'b> {
    ctx: &'a mut Ctx<'b>,
    base: u64,
    first: bool,
}

unsafe extern "system" fn progress_routine(
    _total: i64,
    transferred: i64,
    _stream_size: i64,
    _stream_transferred: i64,
    _stream_number: u32,
    _reason: LPPROGRESS_ROUTINE_CALLBACK_REASON,
    _src: HANDLE,
    _dst: HANDLE,
    data: *const core::ffi::c_void,
) -> windows::Win32::Storage::FileSystem::COPYPROGRESSROUTINE_PROGRESS {
    use windows::Win32::Storage::FileSystem::{PROGRESS_CANCEL, PROGRESS_CONTINUE};
    let cb = &mut *(data as *mut CopyCb);
    if cb.ctx.ctrl.is_paused() {
        cb.ctx.emit(true);
    }
    if cb.ctx.ctrl.checkpoint() {
        return PROGRESS_CANCEL;
    }
    cb.ctx.bytes_done = cb.base + transferred as u64;
    // the first data chunk of every file is reported immediately, the rest is throttled
    let force = cb.first && transferred > 0;
    if force {
        cb.first = false;
    }
    cb.ctx.emit(force);
    PROGRESS_CONTINUE
}

/// Copies to `<target>.aurel-partial`, then renames into place.
fn copy_file_atomic(ctx: &mut Ctx, src: &Path, target: &Path, replace: bool, is_symlink: bool) -> Result<(), FsError> {
    use windows::Win32::Storage::FileSystem::{COPY_FILE_COPY_SYMLINK, COPY_FILE_FAIL_IF_EXISTS, COPY_FILE_NO_BUFFERING};
    let parent = target.parent().unwrap();
    let tname = target.file_name().unwrap().to_string_lossy().into_owned();
    let mut partial = parent.join(format!("{tname}{PARTIAL_SUFFIX}"));
    let mut i = 2;
    while fs::symlink_metadata(&partial).is_ok() {
        partial = parent.join(format!("{tname}.{i}{PARTIAL_SUFFIX}"));
        i += 1;
    }
    let (s, p) = (wide(src), wide(&partial));
    let mut flags = COPY_FILE_FAIL_IF_EXISTS;
    if is_symlink {
        flags |= COPY_FILE_COPY_SYMLINK;
    }
    if fs::metadata(src).map(|m| m.len() > 512 * 1024 * 1024).unwrap_or(false) {
        flags |= COPY_FILE_NO_BUFFERING; // large files: avoid trashing the cache
    }
    let base = ctx.bytes_done;
    let mut cb = CopyCb { ctx, base, first: true };
    let res = unsafe {
        CopyFileExW(
            PCWSTR(s.as_ptr()),
            PCWSTR(p.as_ptr()),
            Some(progress_routine),
            Some(&mut cb as *mut CopyCb as *const _),
            None,
            flags,
        )
    };
    let ctx = cb.ctx;
    if let Err(e) = res {
        let _ = fs::remove_file(&partial);
        if ctx.ctrl.is_cancelled() {
            return Err(FsError::cancelled());
        }
        return Err(win_err(e, src));
    }
    // Commit.
    let t = wide(target);
    let commit = if replace {
        unsafe { MoveFileExW(PCWSTR(p.as_ptr()), PCWSTR(t.as_ptr()), MOVEFILE_REPLACE_EXISTING) }.map_err(|e| win_err(e, target))
    } else {
        move_no_replace(&partial, target).map_err(|e| FsError::io(e, target))
    };
    if let Err(e) = commit {
        let _ = fs::remove_file(&partial);
        return Err(e);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use parking_lot::Mutex;
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct TestDelegate {
        choice: ConflictChoice,
        conflicts: AtomicUsize,
        last: Mutex<Option<Progress>>,
        cancel_after_progress: Option<(&'static Control, usize)>,
        progress_calls: AtomicUsize,
    }
    impl TestDelegate {
        fn new(choice: ConflictChoice) -> Self {
            Self { choice, conflicts: AtomicUsize::new(0), last: Mutex::new(None), cancel_after_progress: None, progress_calls: AtomicUsize::new(0) }
        }
    }
    impl Delegate for TestDelegate {
        fn on_conflict(&self, _c: &Conflict) -> ConflictDecision {
            self.conflicts.fetch_add(1, Ordering::SeqCst);
            ConflictDecision { choice: self.choice, apply_to_all: false }
        }
        fn on_error(&self, _e: &FsError) -> ErrorChoice {
            ErrorChoice::Skip
        }
        fn on_progress(&self, p: &Progress) {
            let n = self.progress_calls.fetch_add(1, Ordering::SeqCst);
            if let Some((c, after)) = self.cancel_after_progress {
                if n >= after && p.bytes_done > 0 {
                    c.cancel();
                }
            }
            *self.last.lock() = Some(p.clone());
        }
    }

    fn tree(root: &Path) {
        fs::create_dir_all(root.join("src/deep/er")).unwrap();
        fs::write(root.join("src/a.txt"), b"alpha").unwrap();
        fs::write(root.join("src/deep/b.bin"), vec![7u8; 100_000]).unwrap();
        fs::write(root.join("src/deep/er/ГњnГЇcГёdГ© еђЌе‰Ќ.txt"), b"u").unwrap();
    }

    fn req(op: OpKind, src: Vec<PathBuf>, dst: &Path) -> TransferRequest {
        TransferRequest { op, sources: src, dest_dir: dst.to_path_buf() }
    }

    #[test]
    fn copy_tree() {
        let t = tempfile::tempdir().unwrap();
        tree(t.path());
        fs::create_dir(t.path().join("dst")).unwrap();
        let d = TestDelegate::new(ConflictChoice::Skip);
        let r = run(&req(OpKind::Copy, vec![t.path().join("src")], &t.path().join("dst")), &Control::new(), &d);
        assert!(r.errors.is_empty(), "{:?}", r.errors);
        assert_eq!(fs::read(t.path().join("dst/src/deep/b.bin")).unwrap().len(), 100_000);
        assert!(t.path().join("dst/src/deep/er/ГњnГЇcГёdГ© еђЌе‰Ќ.txt").exists());
        assert!(t.path().join("src/a.txt").exists(), "copy keeps source");
        let p = d.last.lock().clone().unwrap();
        assert_eq!(p.phase, Phase::Done);
        assert_eq!(p.bytes_done, p.bytes_total);
        assert_eq!(p.bytes_total, 100_006);
        // no partial files left behind
        assert!(!format!("{:?}", read_dir_all(&t.path().join("dst/src")).unwrap()).contains(PARTIAL_SUFFIX));
    }

    #[test]
    fn copy_into_same_folder_makes_copy_name() {
        let t = tempfile::tempdir().unwrap();
        fs::write(t.path().join("doc.txt"), b"1").unwrap();
        let d = TestDelegate::new(ConflictChoice::Skip);
        run(&req(OpKind::Copy, vec![t.path().join("doc.txt")], t.path()), &Control::new(), &d);
        run(&req(OpKind::Copy, vec![t.path().join("doc.txt")], t.path()), &Control::new(), &d);
        assert!(t.path().join("doc - Copy.txt").exists());
        assert!(t.path().join("doc - Copy (2).txt").exists());
        assert_eq!(d.conflicts.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn conflicts_never_silently_overwrite() {
        let t = tempfile::tempdir().unwrap();
        fs::create_dir_all(t.path().join("a")).unwrap();
        fs::create_dir_all(t.path().join("b")).unwrap();
        fs::write(t.path().join("a/f.txt"), b"new").unwrap();
        fs::write(t.path().join("b/f.txt"), b"old").unwrap();
        let src = vec![t.path().join("a/f.txt")];

        let skip = TestDelegate::new(ConflictChoice::Skip);
        let r = run(&req(OpKind::Copy, src.clone(), &t.path().join("b")), &Control::new(), &skip);
        assert_eq!(skip.conflicts.load(Ordering::SeqCst), 1);
        assert_eq!(r.skipped, 1);
        assert_eq!(fs::read(t.path().join("b/f.txt")).unwrap(), b"old");

        let both = TestDelegate::new(ConflictChoice::KeepBoth);
        run(&req(OpKind::Copy, src.clone(), &t.path().join("b")), &Control::new(), &both);
        assert_eq!(fs::read(t.path().join("b/f (2).txt")).unwrap(), b"new");
        assert_eq!(fs::read(t.path().join("b/f.txt")).unwrap(), b"old");

        let rep = TestDelegate::new(ConflictChoice::Replace);
        run(&req(OpKind::Copy, src, &t.path().join("b")), &Control::new(), &rep);
        assert_eq!(fs::read(t.path().join("b/f.txt")).unwrap(), b"new");
    }

    #[test]
    fn move_same_volume_and_merge() {
        let t = tempfile::tempdir().unwrap();
        tree(t.path());
        fs::create_dir_all(t.path().join("dst/src/deep")).unwrap();
        fs::write(t.path().join("dst/src/deep/b.bin"), b"existing").unwrap();
        let d = TestDelegate::new(ConflictChoice::Replace);
        let r = run(&req(OpKind::Move, vec![t.path().join("src")], &t.path().join("dst")), &Control::new(), &d);
        assert!(r.errors.is_empty(), "{:?}", r.errors);
        assert_eq!(fs::read(t.path().join("dst/src/deep/b.bin")).unwrap().len(), 100_000);
        assert!(t.path().join("dst/src/a.txt").exists());
        assert!(!t.path().join("src").exists(), "fully moved source folder is removed");
    }

    #[test]
    fn refuses_copy_into_itself() {
        let t = tempfile::tempdir().unwrap();
        tree(t.path());
        let d = TestDelegate::new(ConflictChoice::Skip);
        let r = run(&req(OpKind::Copy, vec![t.path().join("src")], &t.path().join("src/deep")), &Control::new(), &d);
        assert_eq!(r.errors.len(), 1);
        assert!(!t.path().join("src/deep/src").exists());
    }

    #[test]
    fn cancel_leaves_no_partial_file() {
        let t = tempfile::tempdir().unwrap();
        fs::create_dir(t.path().join("dst")).unwrap();
        let big = t.path().join("big.bin");
        let f = fs::File::create(&big).unwrap();
        f.set_len(256 * 1024 * 1024).unwrap();
        drop(f);
        let ctrl: &'static Control = Box::leak(Box::new(Control::new()));
        let mut d = TestDelegate::new(ConflictChoice::Skip);
        d.cancel_after_progress = Some((ctrl, 2));
        let r = run(&req(OpKind::Copy, vec![big], &t.path().join("dst")), ctrl, &d);
        assert!(r.cancelled);
        let left = read_dir_all(&t.path().join("dst")).unwrap();
        assert!(left.is_empty(), "left behind: {:?}", left.iter().map(|e| &e.name).collect::<Vec<_>>());
    }

    #[test]
    fn pause_and_resume() {
        let t = tempfile::tempdir().unwrap();
        fs::create_dir(t.path().join("dst")).unwrap();
        fs::write(t.path().join("x"), vec![1u8; 4 * 1024 * 1024]).unwrap();
        let ctrl = std::sync::Arc::new(Control::new());
        ctrl.pause();
        let c2 = ctrl.clone();
        let h = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            c2.resume();
        });
        let start = Instant::now();
        let d = TestDelegate::new(ConflictChoice::Skip);
        let r = run(&req(OpKind::Copy, vec![t.path().join("x")], &t.path().join("dst")), &ctrl, &d);
        h.join().unwrap();
        assert!(start.elapsed() >= Duration::from_millis(140));
        assert_eq!(r.completed, 1);
    }
}
