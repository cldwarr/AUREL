//! COM apartment helpers. Shell objects require single-threaded apartments, so shell work
//! runs on a small pool of dedicated STA threads instead of the async runtime's threads.

use parking_lot::Mutex;
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;
use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, COINIT, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};

pub fn init_sta() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT(COINIT_APARTMENTTHREADED.0 | COINIT_DISABLE_OLE1DDE.0));
    }
}

/// Takes ownership of a CoTaskMem-allocated wide string.
pub fn take_pwstr(p: windows::core::PWSTR) -> String {
    if p.is_null() {
        return String::new();
    }
    unsafe {
        let s = p.to_string().unwrap_or_default();
        CoTaskMemFree(Some(p.0 as *const _));
        s
    }
}

type Job = Box<dyn FnOnce() + Send>;

/// A fixed pool of STA worker threads.
pub struct StaPool {
    tx: Mutex<Sender<Job>>,
}

impl StaPool {
    pub fn new(name: &str, threads: usize) -> Self {
        let (tx, rx) = channel::<Job>();
        let rx: Arc<Mutex<Receiver<Job>>> = Arc::new(Mutex::new(rx));
        for i in 0..threads.max(1) {
            let rx = rx.clone();
            std::thread::Builder::new()
                .name(format!("{name}-{i}"))
                .spawn(move || {
                    init_sta();
                    loop {
                        let job = { rx.lock().recv() };
                        match job {
                            Ok(job) => job(),
                            Err(_) => break,
                        }
                    }
                })
                .expect("spawn STA worker");
        }
        Self { tx: Mutex::new(tx) }
    }

    /// Queues `f` on an STA thread without waiting.
    pub fn spawn(&self, f: impl FnOnce() + Send + 'static) {
        let _ = self.tx.lock().send(Box::new(f));
    }

    /// Runs `f` on an STA thread and blocks until it returns.
    pub fn run<R: Send + 'static>(&self, f: impl FnOnce() -> R + Send + 'static) -> R {
        let (rtx, rrx) = channel();
        let job: Job = Box::new(move || {
            let _ = rtx.send(f());
        });
        self.tx.lock().send(job).expect("STA pool alive");
        rrx.recv().expect("STA job panicked")
    }
}

pub fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

pub fn wide_path(p: &std::path::Path) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    p.as_os_str().encode_wide().chain(Some(0)).collect()
}
