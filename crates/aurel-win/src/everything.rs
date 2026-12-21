//! Search and folder sizes through a running **Everything** (voidtools) instance.
//!
//! Talks to Everything's public IPC directly (the protocol the official SDK wraps), so no DLL
//! has to be shipped: a query is a `WM_COPYDATA` message to Everything's hidden window, and the
//! reply arrives as a `WM_COPYDATA` sent back to a message-only window that we create on the
//! calling thread for the duration of the query. Works with Everything 1.4 (and 1.5 in 1.4
//! compatibility mode). When Everything is not running every call returns `Unavailable` and
//! AUREL falls back to its own code paths.

use std::cell::RefCell;
use std::path::PathBuf;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use serde::Serialize;
use windows::core::{w, PCWSTR};
use windows::Win32::Foundation::ERROR_SUCCESS;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::DataExchange::COPYDATASTRUCT;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};
use windows::Win32::UI::WindowsAndMessaging::*;

const EVERYTHING_CLASS: PCWSTR = w!("EVERYTHING_TASKBAR_NOTIFICATION");
const REPLY_CLASS: PCWSTR = w!("AurelEverythingReply");

// --- protocol constants (everything_ipc.h) ---
const WM_EVERYTHING_IPC: u32 = WM_USER;
const IPC_GET_MAJOR_VERSION: usize = 0;
const IPC_GET_MINOR_VERSION: usize = 1;
const IPC_GET_REVISION: usize = 2;
const IPC_GET_BUILD_NUMBER: usize = 3;
const IPC_IS_DB_LOADED: usize = 401;
const IPC_IS_FILE_INFO_INDEXED: usize = 411;
const FILE_INFO_FILE_SIZE: usize = 1;
const FILE_INFO_FOLDER_SIZE: usize = 2;
const FILE_INFO_DATE_MODIFIED: usize = 4;
const FILE_INFO_ATTRIBUTES: usize = 6;

const COPYDATA_QUERY2W: usize = 18;

const ITEM_FOLDER: u32 = 0x1;
const ITEM_DRIVE: u32 = 0x2;

const REQ_FILE_NAME: u32 = 0x1;
const REQ_PATH: u32 = 0x2;
const REQ_FULL_PATH: u32 = 0x4;
const REQ_EXTENSION: u32 = 0x8;
const REQ_SIZE: u32 = 0x10;
const REQ_DATE_CREATED: u32 = 0x20;
const REQ_DATE_MODIFIED: u32 = 0x40;
const REQ_DATE_ACCESSED: u32 = 0x80;
const REQ_ATTRIBUTES: u32 = 0x100;

const MATCH_CASE: u32 = 0x1;
const MATCH_WHOLE_WORD: u32 = 0x2;
const MATCH_PATH: u32 = 0x4;
const MATCH_REGEX: u32 = 0x8;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EvError {
    /// Everything is not running (or runs elevated and refuses our messages).
    Unavailable,
    /// Everything did not answer in time.
    Timeout,
    /// The reply could not be parsed.
    BadReply,
}

impl std::fmt::Display for EvError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            EvError::Unavailable => "Everything is not running.",
            EvError::Timeout => "Everything did not respond in time.",
            EvError::BadReply => "Everything sent a reply AUREL could not read.",
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// Running and reachable.
    pub available: bool,
    /// Installed on this PC, running or not: [`start`] can start it.
    pub installed: bool,
    pub version: String,
    pub db_loaded: bool,
    /// Folder sizes are indexed (Everything → Options → Indexes → "Index folder size").
    pub folder_sizes: bool,
    pub file_sizes: bool,
    pub dates_modified: bool,
    /// Attributes are indexed, so results can be filtered for hidden/system files cheaply.
    pub attributes: bool,
}

/// Sort orders understood by Everything (EVERYTHING_SORT_*).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Sort {
    NameAsc,
    NameDesc,
    PathAsc,
    PathDesc,
    SizeAsc,
    SizeDesc,
    ExtensionAsc,
    ExtensionDesc,
    ModifiedAsc,
    ModifiedDesc,
}

impl Sort {
    fn code(self) -> u32 {
        match self {
            Sort::NameAsc => 1,
            Sort::NameDesc => 2,
            Sort::PathAsc => 3,
            Sort::PathDesc => 4,
            Sort::SizeAsc => 5,
            Sort::SizeDesc => 6,
            Sort::ExtensionAsc => 7,
            Sort::ExtensionDesc => 8,
            Sort::ModifiedAsc => 13,
            Sort::ModifiedDesc => 14,
        }
    }
}

#[derive(Debug, Clone)]
pub struct Query {
    pub search: String,
    pub offset: u32,
    pub max_results: u32,
    pub sort: Sort,
    pub match_case: bool,
    pub whole_word: bool,
    pub match_path: bool,
    pub regex: bool,
    /// Also return attributes. Only cheap when Everything indexes them ([`Status::attributes`]);
    /// otherwise Everything reads them from disk for every result.
    pub attributes: bool,
}

impl Query {
    pub fn new(search: impl Into<String>) -> Self {
        Self { search: search.into(), offset: 0, max_results: u32::MAX, sort: Sort::NameAsc, match_case: false, whole_word: false, match_path: false, regex: false, attributes: false }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub name: String,
    /// Folder that contains the item.
    pub parent: String,
    pub is_dir: bool,
    /// Bytes; `-1` when Everything does not know (e.g. folder sizes not indexed).
    pub size: i64,
    /// Unix milliseconds; `0` when unknown.
    pub modified: i64,
    /// Win32 attributes; `0` when not requested.
    pub attributes: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Results {
    /// Total number of matches (may exceed `items.len()` when `max_results` cut the list).
    pub total: u32,
    pub items: Vec<Item>,
}

fn everything_window() -> Option<HWND> {
    unsafe { FindWindowW(EVERYTHING_CLASS, PCWSTR::null()).ok().filter(|h| !h.is_invalid()) }
}

/// Read-only IPC commands this module may send. Everything's command space also contains
/// destructive commands (EXIT = 4, REBUILD_DB = 405, …); restricting `ipc` to this list makes
/// it impossible to send one by mistake.
const READ_ONLY_COMMANDS: [usize; 6] = [IPC_GET_MAJOR_VERSION, IPC_GET_MINOR_VERSION, IPC_GET_REVISION, IPC_GET_BUILD_NUMBER, IPC_IS_DB_LOADED, IPC_IS_FILE_INFO_INDEXED];

/// `SendMessage(everything, WM_USER, command, argument)` with a timeout, so a hung Everything
/// can never freeze AUREL.
fn ipc(hwnd: HWND, command: usize, argument: usize) -> Option<usize> {
    assert!(READ_ONLY_COMMANDS.contains(&command), "not a read-only Everything command: {command}");
    let mut result = 0usize;
    let ok = unsafe { SendMessageTimeoutW(hwnd, WM_EVERYTHING_IPC, WPARAM(command), LPARAM(argument as isize), SMTO_ABORTIFHUNG | SMTO_BLOCK, 1500, Some(&mut result)) };
    (ok.0 != 0).then_some(result)
}

pub fn status() -> Status {
    let Some(h) = everything_window() else {
        return Status { available: false, installed: executable().is_some(), version: String::new(), db_loaded: false, folder_sizes: false, file_sizes: false, dates_modified: false, attributes: false };
    };
    let v = |c| ipc(h, c, 0).unwrap_or(0);
    let indexed = |what| ipc(h, IPC_IS_FILE_INFO_INDEXED, what).unwrap_or(0) != 0;
    Status {
        available: true,
        installed: true,
        version: format!("{}.{}.{}.{}", v(IPC_GET_MAJOR_VERSION), v(IPC_GET_MINOR_VERSION), v(IPC_GET_REVISION), v(IPC_GET_BUILD_NUMBER)),
        db_loaded: v(IPC_IS_DB_LOADED) != 0,
        folder_sizes: indexed(FILE_INFO_FOLDER_SIZE),
        file_sizes: indexed(FILE_INFO_FILE_SIZE),
        dates_modified: indexed(FILE_INFO_DATE_MODIFIED),
        attributes: indexed(FILE_INFO_ATTRIBUTES),
    }
}

pub fn is_available() -> bool {
    everything_window().is_some()
}

/// `Everything.exe` of a normal (all users) installation. Only places that need administrator rights
/// to write to are looked at: the installer's key in HKLM and the Program Files folder.
pub fn executable() -> Option<PathBuf> {
    let registered = unsafe {
        let mut buf = [0u16; 1024];
        let mut len = std::mem::size_of_val(&buf) as u32;
        let r = RegGetValueW(
            HKEY_LOCAL_MACHINE,
            w!(r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Everything"),
            w!("InstallLocation"),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr().cast()),
            Some(&mut len),
        );
        (r == ERROR_SUCCESS).then(|| PathBuf::from(String::from_utf16_lossy(&buf[..(len as usize / 2).saturating_sub(1)]).trim_matches('"')))
    };
    let default = std::env::var_os("ProgramFiles").map(|p| PathBuf::from(p).join("Everything"));
    registered.into_iter().chain(default).filter(|d| d.is_absolute()).map(|d| d.join("Everything.exe")).find(|p| p.is_file())
}

/// Starts an installed Everything in the notification area, the way its own autostart entry does.
/// Does nothing when it already runs. It is not a part of AUREL's process group, so it stays when AUREL ends.
pub fn start() -> std::io::Result<()> {
    use std::os::windows::process::CommandExt;
    const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
    if is_available() {
        return Ok(());
    }
    let exe = executable().ok_or(std::io::ErrorKind::NotFound)?;
    let run = |flags| std::process::Command::new(&exe).arg("-startup").current_dir(exe.parent().unwrap_or(&exe)).creation_flags(flags).spawn();
    // a job that does not let its processes leave refuses the flag
    run(CREATE_BREAKAWAY_FROM_JOB).or_else(|_| run(0)).map(drop)
}

// ---------------------------------------------------------------------------------------------
// reply window

thread_local! {
    /// (expected reply id, received bytes)
    static REPLY: RefCell<(usize, Option<Vec<u8>>)> = const { RefCell::new((0, None)) };
}

unsafe extern "system" fn reply_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if msg == WM_COPYDATA && lparam.0 != 0 {
        let cds = &*(lparam.0 as *const COPYDATASTRUCT);
        let matched = REPLY.with(|r| {
            let mut r = r.borrow_mut();
            if cds.dwData == r.0 && !cds.lpData.is_null() {
                r.1 = Some(std::slice::from_raw_parts(cds.lpData as *const u8, cds.cbData as usize).to_vec());
                true
            } else {
                false
            }
        });
        if matched {
            return LRESULT(1);
        }
    }
    DefWindowProcW(hwnd, msg, wparam, lparam)
}

fn register_class() -> bool {
    static REGISTERED: OnceLock<bool> = OnceLock::new();
    *REGISTERED.get_or_init(|| unsafe {
        let instance = GetModuleHandleW(None).map(|m| m.into()).unwrap_or_default();
        let wc = WNDCLASSEXW { cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32, lpfnWndProc: Some(reply_proc), hInstance: instance, lpszClassName: REPLY_CLASS, ..Default::default() };
        RegisterClassExW(&wc) != 0
    })
}

struct ReplyWindow(HWND);
impl Drop for ReplyWindow {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyWindow(self.0);
        }
    }
}

static NEXT_REPLY: AtomicU32 = AtomicU32::new(0x4155_0000); // "AU" prefix keeps ids recognisable

/// Runs one query. Blocking; call from a worker thread (it pumps that thread's messages).
pub fn query(q: &Query) -> Result<Results, EvError> {
    let target = everything_window().ok_or(EvError::Unavailable)?;
    if !register_class() {
        return Err(EvError::Unavailable);
    }
    let reply_hwnd = unsafe {
        CreateWindowExW(WINDOW_EX_STYLE(0), REPLY_CLASS, w!(""), WINDOW_STYLE(0), 0, 0, 0, 0, Some(HWND_MESSAGE), None, None, None).map_err(|_| EvError::Unavailable)?
    };
    let _guard = ReplyWindow(reply_hwnd);
    let reply_id = NEXT_REPLY.fetch_add(1, Ordering::Relaxed) as usize;
    REPLY.with(|r| *r.borrow_mut() = (reply_id, None));

    let request = REQ_FILE_NAME | REQ_PATH | REQ_SIZE | REQ_DATE_MODIFIED | if q.attributes { REQ_ATTRIBUTES } else { 0 };
    let mut flags = 0;
    if q.match_case {
        flags |= MATCH_CASE;
    }
    if q.whole_word {
        flags |= MATCH_WHOLE_WORD;
    }
    if q.match_path {
        flags |= MATCH_PATH;
    }
    if q.regex {
        flags |= MATCH_REGEX;
    }

    // EVERYTHING_IPC_QUERY2 followed by the NUL-terminated UTF-16 search string
    let mut buf: Vec<u8> = Vec::with_capacity(28 + q.search.len() * 2 + 2);
    for v in [reply_hwnd.0 as usize as u32, reply_id as u32, flags, q.offset, q.max_results, request, q.sort.code()] {
        buf.extend_from_slice(&v.to_le_bytes());
    }
    for u in q.search.encode_utf16().chain(std::iter::once(0)) {
        buf.extend_from_slice(&u.to_le_bytes());
    }
    let cds = COPYDATASTRUCT { dwData: COPYDATA_QUERY2W, cbData: buf.len() as u32, lpData: buf.as_mut_ptr().cast() };
    let mut accepted = 0usize;
    let sent = unsafe {
        SendMessageTimeoutW(target, WM_COPYDATA, WPARAM(reply_hwnd.0 as usize), LPARAM(&cds as *const _ as isize), SMTO_ABORTIFHUNG | SMTO_BLOCK, 3000, Some(&mut accepted))
    };
    if sent.0 == 0 || accepted == 0 {
        return Err(EvError::Unavailable);
    }

    // pump this thread's messages until the reply arrives
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if let Some(bytes) = REPLY.with(|r| r.borrow_mut().1.take()) {
            return parse_reply(&bytes, request);
        }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(EvError::Timeout);
        }
        unsafe {
            MsgWaitForMultipleObjects(None, false, left.as_millis().min(100) as u32, QS_ALLINPUT);
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    }
}

fn parse_reply(b: &[u8], request: u32) -> Result<Results, EvError> {
    let u32_at = |o: usize| -> Result<u32, EvError> { b.get(o..o + 4).map(|s| u32::from_le_bytes(s.try_into().unwrap())).ok_or(EvError::BadReply) };
    let u64_at = |o: usize| -> Result<u64, EvError> { b.get(o..o + 8).map(|s| u64::from_le_bytes(s.try_into().unwrap())).ok_or(EvError::BadReply) };
    let str_at = |o: &mut usize| -> Result<String, EvError> {
        let len = u32_at(*o)? as usize;
        *o += 4;
        let bytes = b.get(*o..*o + len * 2).ok_or(EvError::BadReply)?;
        *o += (len + 1) * 2; // text + NUL
        let units: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        Ok(String::from_utf16_lossy(&units))
    };

    // EVERYTHING_IPC_LIST2 { totitems, numitems, offset, request_flags, sort_type, items[] }
    let total = u32_at(0)?;
    let count = u32_at(4)? as usize;
    let reply_flags = u32_at(12)?;
    if reply_flags & request != request {
        // Everything always answers what was asked; anything else is a protocol mismatch
        return Err(EvError::BadReply);
    }
    let mut items = Vec::with_capacity(count);
    for i in 0..count {
        let base = 20 + i * 8;
        let item_flags = u32_at(base)?;
        let mut o = u32_at(base + 4)? as usize;
        let mut name = String::new();
        let mut parent = String::new();
        let mut size = -1i64;
        let mut modified = 0i64;
        let mut attributes = 0u32;
        // fields appear in flag order
        if reply_flags & REQ_FILE_NAME != 0 {
            name = str_at(&mut o)?;
        }
        if reply_flags & REQ_PATH != 0 {
            parent = str_at(&mut o)?;
        }
        if reply_flags & REQ_FULL_PATH != 0 {
            let _ = str_at(&mut o)?;
        }
        if reply_flags & REQ_EXTENSION != 0 {
            let _ = str_at(&mut o)?;
        }
        if reply_flags & REQ_SIZE != 0 {
            let v = u64_at(o)?;
            o += 8;
            size = if v == u64::MAX { -1 } else { v as i64 };
        }
        if reply_flags & REQ_DATE_CREATED != 0 {
            o += 8;
        }
        if reply_flags & REQ_DATE_MODIFIED != 0 {
            let ft = u64_at(o)?;
            o += 8;
            modified = if ft == u64::MAX || ft == 0 { 0 } else { aurel_fs::entry::filetime_to_unix_ms(ft) };
        }
        if reply_flags & REQ_DATE_ACCESSED != 0 {
            o += 8;
        }
        if reply_flags & REQ_ATTRIBUTES != 0 {
            attributes = u32_at(o)?;
            o += 4;
        }
        let _ = o;
        // a drive root comes back as name "C:" with an empty path
        let is_drive = item_flags & ITEM_DRIVE != 0;
        if is_drive && parent.is_empty() {
            parent = String::new();
            name = format!("{name}\\");
        }
        items.push(Item { name, parent, is_dir: item_flags & (ITEM_FOLDER | ITEM_DRIVE) != 0, size, modified, attributes });
    }
    Ok(Results { total, items })
}

/// Escapes a path for use inside an Everything search (`"..."` with doubled quotes is not
/// supported, but paths cannot contain `"` on Windows anyway).
fn quoted(path: &str) -> String {
    format!("\"{}\"", path.trim_end_matches('\\'))
}

/// Restricts a user search to `dir` and everything below it.
pub fn scoped_search(dir: Option<&str>, user: &str) -> String {
    match dir {
        // a quoted term containing `\` is matched against the full path; the trailing `\`
        // keeps "C:\Foo" from also matching "C:\Foobar"
        Some(d) => format!("\"{}\\\" {}", d.trim_end_matches('\\'), user.trim()),
        None => user.trim().to_string(),
    }
}

/// Sizes of the direct sub-folders of `dir`, keyed by lower-case folder name.
/// Empty when Everything does not index folder sizes.
pub fn folder_sizes(dir: &str) -> Result<HashMap<String, u64>, EvError> {
    let q = Query::new(format!("folder: parent:{}", quoted(dir)));
    let r = query(&q)?;
    Ok(r.items.into_iter().filter(|i| i.is_dir && i.size >= 0).map(|i| (i.name.to_lowercase(), i.size as u64)).collect())
}

/// Size of one folder (recursive), if Everything knows it.
pub fn folder_size(path: &str) -> Result<Option<u64>, EvError> {
    let p = path.trim_end_matches('\\');
    let Some((parent, name)) = p.rsplit_once('\\') else { return Ok(None) };
    let parent = if parent.ends_with(':') { format!("{parent}\\") } else { parent.to_string() };
    let q = Query::new(format!("folder: parent:{} wfn:{}", quoted(&parent), quoted(name)));
    let r = query(&q)?;
    Ok(r.items.into_iter().find(|i| i.is_dir && i.size >= 0).map(|i| i.size as u64))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scoped_search_adds_path_prefix() {
        assert_eq!(scoped_search(Some("C:\\Users\\a\\"), " foo "), "\"C:\\Users\\a\\\" foo");
        assert_eq!(scoped_search(Some("C:\\"), "x"), "\"C:\\\" x");
        assert_eq!(scoped_search(None, "x"), "x");
    }

    #[test]
    fn parses_reply() {
        // one folder "Docs" in "C:\Users", size 1234, modified = FILETIME of the Unix epoch
        let mut b = Vec::new();
        let flags = REQ_FILE_NAME | REQ_PATH | REQ_SIZE | REQ_DATE_MODIFIED;
        for v in [7u32, 1, 0, flags, 1] {
            b.extend_from_slice(&v.to_le_bytes());
        }
        b.extend_from_slice(&ITEM_FOLDER.to_le_bytes());
        b.extend_from_slice(&28u32.to_le_bytes());
        let put_str = |b: &mut Vec<u8>, s: &str| {
            let u: Vec<u16> = s.encode_utf16().collect();
            b.extend_from_slice(&(u.len() as u32).to_le_bytes());
            for x in u.iter().chain(std::iter::once(&0)) {
                b.extend_from_slice(&x.to_le_bytes());
            }
        };
        put_str(&mut b, "Docs");
        put_str(&mut b, "C:\\Users");
        b.extend_from_slice(&1234u64.to_le_bytes());
        b.extend_from_slice(&116_444_736_000_000_000u64.to_le_bytes());
        let r = parse_reply(&b, flags).unwrap();
        assert_eq!(r.total, 7);
        assert_eq!(r.items.len(), 1);
        let it = &r.items[0];
        assert_eq!((it.name.as_str(), it.parent.as_str(), it.is_dir, it.size, it.modified), ("Docs", "C:\\Users", true, 1234, 0));
    }

    /// Talks to the real Everything when it is running; skipped otherwise.
    #[test]
    fn live_everything_if_running() {
        if !is_available() {
            eprintln!("Everything not running — skipped");
            return;
        }
        let s = status();
        assert!(s.available && s.installed && !s.version.is_empty(), "{s:?}");
        eprintln!("{s:?}");
        let windir = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
        let mut q = Query::new(scoped_search(Some(&windir), "notepad.exe"));
        q.max_results = 50;
        let r = query(&q).unwrap();
        assert!(r.total >= 1, "no notepad.exe under {windir}");
        assert!(r.items.iter().all(|i| i.parent.to_lowercase().starts_with(&windir.to_lowercase())), "{:?}", r.items);
        assert!(r.items.iter().any(|i| i.name.eq_ignore_ascii_case("notepad.exe") && i.size > 0));
        if s.folder_sizes {
            let t = Instant::now();
            let sizes = folder_sizes(&windir).unwrap();
            eprintln!("{} folder sizes in {:?}; System32 = {:?}", sizes.len(), t.elapsed(), sizes.get("system32"));
            assert!(sizes.get("system32").copied().unwrap_or(0) > 100 * 1024 * 1024, "{:?}", sizes.get("system32"));
            assert!(folder_size(&format!("{windir}\\System32")).unwrap().unwrap_or(0) > 100 * 1024 * 1024);
        }
    }
}
