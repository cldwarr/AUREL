//! Archives for AUREL.
//!
//! * ZIP files can be browsed like folders (`D:\a.zip\docs\b.txt`), read-only.
//! * ZIP, 7z and TAR (plain, .gz, .bz2, .xz) can be extracted; ZIP can be created.
//!
//! Safety rules, the same as for every other AUREL operation:
//! * nothing is ever overwritten: new items get a free name (`name (2)`), files are created with
//!   `create_new`;
//! * entry paths are cleaned before use: no `..`, no absolute paths or drive letters, no device
//!   names or characters Windows forbids, so nothing can be written outside the destination;
//! * links stored in archives are not recreated;
//! * free space is checked against the declared size, and writing stops if an entry turns out to be
//!   larger than it claimed (zip bombs);
//! * a new ZIP is written to `*.aurel-partial` and renamed only when complete.

use aurel_fs::entry::{attr, filetime_to_unix_ms, Entry};
use aurel_fs::path::{display_string, split_ext, to_extended, validate_name};
use aurel_fs::{ErrorKind, FsError, FsResult};
use parking_lot::Mutex;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[cfg(test)]
mod tests;

/* ------------------------------------------------------------------ formats */

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Format {
    Zip,
    SevenZ,
    Tar,
    TarGz,
    TarBz2,
    TarXz,
}

/// The archive format implied by a file name, if AUREL can extract it.
pub fn format_of(name: &str) -> Option<Format> {
    let l = name.to_ascii_lowercase();
    Some(if l.ends_with(".tar.gz") || l.ends_with(".tgz") {
        Format::TarGz
    } else if l.ends_with(".tar.bz2") || l.ends_with(".tbz2") || l.ends_with(".tbz") {
        Format::TarBz2
    } else if l.ends_with(".tar.xz") || l.ends_with(".txz") {
        Format::TarXz
    } else if l.ends_with(".tar") {
        Format::Tar
    } else if l.ends_with(".7z") {
        Format::SevenZ
    } else if l.ends_with(".zip") {
        Format::Zip
    } else {
        return None;
    })
}

fn err(kind: ErrorKind, msg: impl Into<String>) -> FsError {
    FsError::new(kind, msg)
}

fn damaged(e: impl std::fmt::Display, archive: &Path) -> FsError {
    tracing::debug!("archive error in {}: {e}", archive.display());
    err(ErrorKind::Io, "The archive is damaged or uses a format AUREL can't read.").with_path(archive)
}

/* ------------------------------------------------------------------ progress */

/// Progress of an extraction or compression, reported every few milliseconds.
#[derive(Debug, Clone, Default)]
pub struct Status {
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub items_done: u64,
    pub items_total: u64,
    pub current: String,
}

/// What a finished extraction / compression did.
#[derive(Debug, Clone, Default)]
pub struct Report {
    /// Top-level items created (display paths): the new folder, or the extracted items.
    pub created: Vec<String>,
    pub completed: u64,
    /// Entries that were not written (links, unsafe paths), with the reason.
    pub skipped: Vec<String>,
    pub cancelled: bool,
}

struct Ctx<'a> {
    cancel: &'a AtomicBool,
    status: Status,
    on_progress: &'a mut dyn FnMut(&Status),
    last_emit: std::time::Instant,
}

impl Ctx<'_> {
    fn tick(&mut self, force: bool) {
        if force || self.last_emit.elapsed() >= Duration::from_millis(80) {
            self.last_emit = std::time::Instant::now();
            (self.on_progress)(&self.status);
        }
    }
    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }
}

/* ------------------------------------------------------------------ names & paths */

/// Archive names are UTF-8 when the archive says so; older Windows tools wrote them in the OEM
/// code page (CP866 on Russian systems), which is what Explorer assumes too.
fn decode_name(raw: &[u8]) -> String {
    if let Ok(s) = std::str::from_utf8(raw) {
        return s.to_string();
    }
    use windows::Win32::Globalization::{MultiByteToWideChar, CP_OEMCP, MULTI_BYTE_TO_WIDE_CHAR_FLAGS};
    unsafe {
        let n = MultiByteToWideChar(CP_OEMCP, MULTI_BYTE_TO_WIDE_CHAR_FLAGS(0), raw, None);
        if n > 0 {
            let mut buf = vec![0u16; n as usize];
            let n = MultiByteToWideChar(CP_OEMCP, MULTI_BYTE_TO_WIDE_CHAR_FLAGS(0), raw, Some(&mut buf));
            return String::from_utf16_lossy(&buf[..n.max(0) as usize]);
        }
    }
    String::from_utf8_lossy(raw).into_owned()
}

/// Splits an entry path into components. `None` for paths that try to leave the archive root
/// (`..`) or are absolute (`/x`, `C:\x`, `\\server\x`).
fn components(name: &str) -> Option<Vec<String>> {
    let s = name.replace('\\', "/");
    if s.starts_with('/') || s.as_bytes().get(1) == Some(&b':') {
        return None;
    }
    let mut out = Vec::new();
    for c in s.split('/') {
        match c {
            "" | "." => {}
            ".." => return None,
            c => out.push(c.to_string()),
        }
    }
    Some(out)
}

const RESERVED: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4",
    "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Makes one path component safe for Windows: forbidden characters become `_`, a trailing dot or
/// space is replaced, device names get a `_` prefix, over-long names are shortened.
pub fn sanitize_component(c: &str) -> String {
    let mut s: String = c
        .chars()
        .map(|ch| if matches!(ch, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || (ch as u32) < 32 { '_' } else { ch })
        .collect();
    while s.ends_with('.') || s.ends_with(' ') {
        s.pop();
        s.push('_');
        if s.chars().all(|c| c == '_') {
            break;
        }
    }
    if s.trim().is_empty() {
        s = "_".into();
    }
    let stem = s.split('.').next().unwrap_or(&s).trim_end().to_string();
    if RESERVED.iter().any(|r| r.eq_ignore_ascii_case(&stem)) {
        s.insert(0, '_');
    }
    while s.encode_utf16().count() > 240 {
        s.pop();
    }
    s
}

fn unique_child(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if fs::symlink_metadata(&first).is_err() {
        return first;
    }
    let (stem, ext) = split_ext(name);
    for i in 2..100_000 {
        let p = dir.join(format!("{stem} ({i}){ext}"));
        if fs::symlink_metadata(&p).is_err() {
            return p;
        }
    }
    dir.join(format!("{stem} ({}){ext}", std::process::id()))
}

/* ------------------------------------------------------------------ times */

fn local_offset_secs() -> i64 {
    static OFF: OnceLock<i64> = OnceLock::new();
    *OFF.get_or_init(|| time::UtcOffset::current_local_offset().map(|o| o.whole_seconds() as i64).unwrap_or(0))
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// ZIP times are local wall-clock times without a zone (like Explorer, read them as local).
fn zip_time_ms(t: Option<zip::DateTime>) -> i64 {
    let Some(t) = t else { return 0 };
    let days = days_from_civil(t.year() as i64, t.month() as i64, t.day() as i64);
    let secs = days * 86_400 + t.hour() as i64 * 3600 + t.minute() as i64 * 60 + t.second() as i64;
    (secs - local_offset_secs()) * 1000
}

fn zip_time_from(st: SystemTime) -> zip::DateTime {
    let secs = st.duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0) + local_offset_secs();
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // civil from days (inverse of days_from_civil)
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    zip::DateTime::from_date_and_time(y.clamp(1980, 2107) as u16, m as u8, d as u8, (rem / 3600) as u8, (rem % 3600 / 60) as u8, (rem % 60) as u8)
        .unwrap_or_default()
}

fn ms_to_system_time(ms: i64) -> Option<SystemTime> {
    (ms > 0).then(|| UNIX_EPOCH + Duration::from_millis(ms as u64))
}

/* ------------------------------------------------------------------ browsing ZIP */

/// If `path` is a ZIP file or lies inside one, returns the archive and the path inside it
/// (`/`-separated, empty for the root). Only components that are real files count, so a folder
/// that happens to be called `x.zip` is still a folder.
pub fn split_browsable(path: &Path) -> Option<(PathBuf, String)> {
    let s = path.to_string_lossy();
    let lower = s.to_ascii_lowercase();
    let mut from = 0;
    while let Some(i) = lower[from..].find(".zip") {
        let end = from + i + 4;
        if end == lower.len() || lower.as_bytes()[end] == b'\\' || lower.as_bytes()[end] == b'/' {
            let archive = PathBuf::from(&s[..end]);
            if to_extended(&archive).ok().and_then(|p| fs::metadata(p).ok()).is_some_and(|m| m.is_file()) {
                let inner = s[end..].trim_matches(|c| c == '\\' || c == '/').replace('\\', "/");
                return Some((archive, inner));
            }
        }
        from = end;
    }
    None
}

struct IndexEntry {
    comps: Vec<String>,
    lower: Vec<String>,
    is_dir: bool,
    size: u64,
    modified: i64,
    index: usize,
}

struct ZipIndex {
    entries: Vec<IndexEntry>,
}

type CacheKey = (PathBuf, u64, Option<SystemTime>);
static CACHE: Mutex<Vec<(CacheKey, Arc<ZipIndex>)>> = Mutex::new(Vec::new());

fn open_zip(archive: &Path) -> FsResult<zip::ZipArchive<BufReader<File>>> {
    let ext = to_extended(archive)?;
    let f = File::open(&ext).map_err(|e| FsError::io(e, archive))?;
    zip::ZipArchive::new(BufReader::new(f)).map_err(|e| damaged(e, archive))
}

/// Central directory of a ZIP, parsed once and kept while the file is unchanged.
fn zip_index(archive: &Path) -> FsResult<Arc<ZipIndex>> {
    let md = fs::metadata(to_extended(archive)?).map_err(|e| FsError::io(e, archive))?;
    let key: CacheKey = (archive.to_path_buf(), md.len(), md.modified().ok());
    if let Some((_, idx)) = CACHE.lock().iter().find(|(k, _)| *k == key) {
        return Ok(idx.clone());
    }
    let mut zip = open_zip(archive)?;
    let mut entries = Vec::with_capacity(zip.len());
    for i in 0..zip.len() {
        let f = zip.by_index_raw(i).map_err(|e| damaged(e, archive))?;
        let name = decode_name(f.name_raw());
        let Some(comps) = components(&name) else { continue };
        if comps.is_empty() || f.is_symlink() {
            continue;
        }
        entries.push(IndexEntry {
            lower: comps.iter().map(|c| c.to_lowercase()).collect(),
            comps,
            is_dir: f.is_dir(),
            size: f.size(),
            modified: zip_time_ms(f.last_modified()),
            index: i,
        });
    }
    let idx = Arc::new(ZipIndex { entries });
    let mut cache = CACHE.lock();
    cache.retain(|(k, _)| k.0 != key.0);
    cache.push((key, idx.clone()));
    if cache.len() > 6 {
        cache.remove(0);
    }
    Ok(idx)
}

fn inner_lower(inner: &str) -> Vec<String> {
    inner.split('/').filter(|c| !c.is_empty()).map(|c| c.to_lowercase()).collect()
}

/// Lists one folder of a ZIP (the archive root for an empty `inner`).
pub fn list_zip(archive: &Path, inner: &str) -> FsResult<Vec<Entry>> {
    let idx = zip_index(archive)?;
    let prefix = inner_lower(inner);
    let mut out: Vec<Entry> = Vec::new();
    let mut seen: HashMap<String, usize> = HashMap::new();
    let mut found_prefix = prefix.is_empty();
    for e in &idx.entries {
        if e.lower.len() <= prefix.len() || e.lower[..prefix.len()] != prefix[..] {
            if e.lower == prefix && e.is_dir {
                found_prefix = true;
            }
            continue;
        }
        found_prefix = true;
        let name = &e.comps[prefix.len()];
        let deeper = e.comps.len() > prefix.len() + 1;
        let is_dir = deeper || e.is_dir;
        let key = name.to_lowercase();
        match seen.get(&key) {
            Some(&i) => {
                // a folder seen only implicitly gets its date from its own entry when there is one
                if !deeper && e.is_dir {
                    out[i].modified = e.modified;
                    out[i].created = e.modified;
                }
            }
            None => {
                seen.insert(key, out.len());
                out.push(Entry {
                    name: name.clone(),
                    is_dir,
                    size: if is_dir { 0 } else { e.size },
                    modified: if deeper { 0 } else { e.modified },
                    created: if deeper { 0 } else { e.modified },
                    attrs: attr::READONLY | if is_dir { attr::DIRECTORY } else { attr::ARCHIVE },
                    link: 0,
                });
            }
        }
    }
    if !found_prefix {
        return Err(err(ErrorKind::NotFound, "The item could not be found.").with_path(archive.join(inner.replace('/', "\\"))));
    }
    Ok(out)
}

/* ------------------------------------------------------------------ writing extracted items */

struct Writer {
    dest: PathBuf,
    /// first component (lower-case) → the free name chosen for it in `dest`
    top: HashMap<String, PathBuf>,
    created: Vec<PathBuf>,
    skipped: Vec<String>,
    completed: u64,
    /// stop when the archive writes more than it declared (plus slack)
    limit: u64,
    written: u64,
}

impl Writer {
    fn new(dest: PathBuf, declared: u64) -> Self {
        Self {
            dest,
            top: HashMap::new(),
            created: Vec::new(),
            skipped: Vec::new(),
            completed: 0,
            limit: if declared == 0 { u64::MAX } else { declared.saturating_mul(2).saturating_add(64 << 20) },
            written: 0,
        }
    }

    /// Destination for an entry, creating the parent folders. `None` when the path is unsafe.
    fn target(&mut self, comps: &[String]) -> FsResult<Option<PathBuf>> {
        if comps.is_empty() {
            return Ok(None);
        }
        let first = sanitize_component(&comps[0]);
        let key = first.to_lowercase();
        let top = match self.top.get(&key) {
            Some(p) => p.clone(),
            None => {
                let p = unique_child(&self.dest, &first);
                self.top.insert(key, p.clone());
                self.created.push(p.clone());
                p
            }
        };
        let mut path = top;
        for c in &comps[1..] {
            let c = sanitize_component(c);
            if validate_name(&c).is_err() {
                return Ok(None);
            }
            path.push(c);
        }
        if !path.starts_with(&self.dest) {
            return Ok(None);
        }
        Ok(Some(path))
    }

    fn dir(&mut self, comps: &[String]) -> FsResult<()> {
        if let Some(p) = self.target(comps)? {
            fs::create_dir_all(&p).map_err(|e| FsError::io(e, &p))?;
        }
        Ok(())
    }

    fn file(&mut self, cx: &mut Ctx, comps: &[String], name_for_ui: &str, reader: &mut dyn Read, modified: Option<SystemTime>) -> FsResult<()> {
        let Some(mut path) = self.target(comps)? else {
            self.skipped.push(name_for_ui.to_string());
            return Ok(());
        };
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| FsError::io(e, parent))?;
        }
        // duplicates inside the archive, or an item that exists already: never overwrite
        let mut file = match File::options().write(true).create_new(true).open(&path) {
            Ok(f) => f,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {
                let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                path = unique_child(path.parent().unwrap_or(&self.dest), &name);
                File::options().write(true).create_new(true).open(&path).map_err(|e| FsError::io(e, &path))?
            }
            Err(e) => return Err(FsError::io(e, &path)),
        };
        cx.status.current = name_for_ui.to_string();
        let res = (|| -> FsResult<()> {
            let mut buf = vec![0u8; 1 << 20];
            loop {
                if cx.cancelled() {
                    return Err(FsError::cancelled());
                }
                let n = reader.read(&mut buf).map_err(|e| err(ErrorKind::Io, format!("The archive is damaged: {e}")))?;
                if n == 0 {
                    break;
                }
                self.written += n as u64;
                if self.written > self.limit {
                    return Err(err(ErrorKind::Io, "The archive unpacks to much more data than it declares; extraction was stopped."));
                }
                file.write_all(&buf[..n]).map_err(|e| FsError::io(e, &path))?;
                cx.status.bytes_done += n as u64;
                cx.tick(false);
            }
            if let Some(t) = modified {
                let _ = file.set_modified(t);
            }
            Ok(())
        })();
        if let Err(e) = res {
            drop(file);
            let _ = fs::remove_file(&path);
            self.created.retain(|p| p != &path);
            return Err(e);
        }
        self.completed += 1;
        cx.status.items_done += 1;
        Ok(())
    }
}

fn free_space(dir: &Path) -> Option<u64> {
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    use std::os::windows::ffi::OsStrExt;
    let w: Vec<u16> = dir.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut free = 0u64;
    unsafe { GetDiskFreeSpaceExW(PCWSTR(w.as_ptr()), Some(&mut free), None, None) }.ok()?;
    Some(free)
}

fn check_space(dest: &Path, needed: u64) -> FsResult<()> {
    if let Some(free) = free_space(dest) {
        if needed > free {
            return Err(err(ErrorKind::Io, "There isn't enough free space on the destination drive.").with_path(dest));
        }
    }
    Ok(())
}

/* ------------------------------------------------------------------ extraction */

/// Where `extract` puts the items.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    /// a new folder named after the archive, next to it (Explorer's "Extract All")
    NewFolder,
    /// straight into the destination folder
    Here,
}

/// Archive name without its archive extension(s): `photos.tar.gz` → `photos`.
pub fn archive_stem(name: &str) -> String {
    let l = name.to_ascii_lowercase();
    for ext in [".tar.gz", ".tar.bz2", ".tar.xz", ".tgz", ".tbz2", ".tbz", ".txz", ".tar", ".7z", ".zip"] {
        if l.ends_with(ext) && l.len() > ext.len() {
            return name[..name.len() - ext.len()].to_string();
        }
    }
    split_ext(name).0.to_string()
}

/// Extracts a whole archive into `dest_dir` (a new folder or directly). On failure or cancel a
/// new folder made for this extraction is removed again; with `Here`, items already written stay.
pub fn extract(archive: &Path, dest_dir: &Path, into: Target, cancel: &AtomicBool, on_progress: &mut dyn FnMut(&Status)) -> FsResult<Report> {
    let name = archive.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let format = format_of(&name).ok_or_else(|| err(ErrorKind::Unsupported, "AUREL can't extract this kind of file.").with_path(archive))?;
    let dest_ext = to_extended(dest_dir)?;
    let (root, made) = match into {
        Target::NewFolder => {
            let folder = unique_child(&dest_ext, &sanitize_component(&archive_stem(&name)));
            fs::create_dir(&folder).map_err(|e| FsError::io(e, &folder))?;
            (folder.clone(), Some(folder))
        }
        Target::Here => (dest_ext.clone(), None),
    };
    let mut cx = Ctx { cancel, status: Status::default(), on_progress, last_emit: std::time::Instant::now() };
    let mut w = Writer::new(root, 0);
    let res = run_extract(archive, format, &mut w, &mut cx, None);
    let cancelled = matches!(&res, Err(e) if e.kind == ErrorKind::Cancelled);
    if let Err(e) = res {
        if let Some(folder) = &made {
            let _ = fs::remove_dir_all(folder);
        }
        if !cancelled {
            return Err(e);
        }
    }
    cx.tick(true);
    let created = match (&made, cancelled) {
        (_, true) if made.is_some() => vec![],
        (Some(folder), _) => vec![display_string(folder)],
        (None, _) => w.created.iter().map(|p| display_string(p)).collect(),
    };
    Ok(Report { created, completed: w.completed, skipped: w.skipped, cancelled })
}

/// Copies items out of a browsed ZIP (`inner` paths of files or folders) into `dest_dir`.
pub fn extract_entries(archive: &Path, inner: &[String], dest_dir: &Path, cancel: &AtomicBool, on_progress: &mut dyn FnMut(&Status)) -> FsResult<Report> {
    let dest_ext = to_extended(dest_dir)?;
    let mut cx = Ctx { cancel, status: Status::default(), on_progress, last_emit: std::time::Instant::now() };
    let mut w = Writer::new(dest_ext, 0);
    let wanted: Vec<Vec<String>> = inner.iter().map(|s| inner_lower(s)).filter(|v| !v.is_empty()).collect();
    let res = run_extract(archive, Format::Zip, &mut w, &mut cx, Some(&wanted));
    let cancelled = matches!(&res, Err(e) if e.kind == ErrorKind::Cancelled);
    if let Err(e) = res {
        if !cancelled {
            return Err(e);
        }
    }
    cx.tick(true);
    Ok(Report { created: w.created.iter().map(|p| display_string(p)).collect(), completed: w.completed, skipped: w.skipped, cancelled })
}

/// For entries of a browsed ZIP: keep only those under one of `wanted`, re-rooted at the wanted
/// item itself (so `docs/a/b.txt` with `docs/a` selected becomes `a/b.txt`).
fn reroot(comps: Vec<String>, wanted: Option<&[Vec<String>]>) -> Option<Vec<String>> {
    let Some(wanted) = wanted else { return Some(comps) };
    let lower: Vec<String> = comps.iter().map(|c| c.to_lowercase()).collect();
    for w in wanted {
        if lower.len() >= w.len() && lower[..w.len()] == w[..] {
            return Some(comps[w.len() - 1..].to_vec());
        }
    }
    None
}

fn run_extract(archive: &Path, format: Format, w: &mut Writer, cx: &mut Ctx, wanted: Option<&[Vec<String>]>) -> FsResult<()> {
    let ext = to_extended(archive)?;
    match format {
        Format::Zip => {
            let mut zip = open_zip(archive)?;
            // totals first: free space and progress
            let mut total = 0u64;
            let mut count = 0u64;
            for i in 0..zip.len() {
                if cx.cancelled() { return Err(FsError::cancelled()); }
                let f = zip.by_index_raw(i).map_err(|e| damaged(e, archive))?;
                let Some(comps) = components(&decode_name(f.name_raw())) else { continue };
                if reroot(comps, wanted).is_some() && !f.is_dir() {
                    total += f.size();
                    count += 1;
                }
            }
            check_space(&w.dest, total)?;
            w.limit = total.saturating_mul(2).saturating_add(64 << 20);
            cx.status.bytes_total = total;
            cx.status.items_total = count;
            cx.tick(true);
            for i in 0..zip.len() {
                if cx.cancelled() {
                    return Err(FsError::cancelled());
                }
                let mut f = zip.by_index(i).map_err(|e| {
                    if e.to_string().to_lowercase().contains("password") {
                        err(ErrorKind::Unsupported, "Password-protected archives are not supported yet.").with_path(archive)
                    } else {
                        damaged(e, archive)
                    }
                })?;
                let name = decode_name(f.name_raw());
                let Some(comps) = components(&name) else {
                    w.skipped.push(name);
                    continue;
                };
                let Some(comps) = reroot(comps, wanted) else { continue };
                if f.is_symlink() {
                    w.skipped.push(name);
                    continue;
                }
                if f.is_dir() {
                    w.dir(&comps)?;
                } else {
                    let modified = ms_to_system_time(zip_time_ms(f.last_modified()));
                    w.file(cx, &comps, &name, &mut f, modified)?;
                }
            }
            Ok(())
        }
        Format::SevenZ => {
            let mut reader = sevenz_rust2::ArchiveReader::open(&ext, sevenz_rust2::Password::empty()).map_err(|e| {
                if e.to_string().to_lowercase().contains("password") {
                    err(ErrorKind::Unsupported, "Password-protected archives are not supported yet.").with_path(archive)
                } else {
                    damaged(e, archive)
                }
            })?;
            let (total, count) = reader.archive().files.iter().filter(|f| !f.is_directory).fold((0u64, 0u64), |(b, n), f| (b + f.size, n + 1));
            check_space(&w.dest, total)?;
            w.limit = total.saturating_mul(2).saturating_add(64 << 20);
            cx.status.bytes_total = total;
            cx.status.items_total = count;
            cx.tick(true);
            let mut failure: Option<FsError> = None;
            let res = reader.for_each_entries_with_decision(|entry, rd| {
                if cx.cancelled() {
                    failure = Some(FsError::cancelled());
                    return Ok(sevenz_rust2::EntryDecision::Stop);
                }
                let name = entry.name.clone();
                let link = entry.has_windows_attributes
                    && (entry.windows_attributes & 0x400 != 0 || (entry.windows_attributes & 0x8000 != 0 && (entry.windows_attributes >> 16) & 0o170000 == 0o120000));
                let step = match components(&name) {
                    None => {
                        w.skipped.push(name);
                        Ok(())
                    }
                    Some(_) if link || entry.is_anti_item => {
                        w.skipped.push(name);
                        Ok(())
                    }
                    Some(comps) if entry.is_directory => w.dir(&comps),
                    Some(comps) => {
                        let modified = entry.has_last_modified_date.then(|| ms_to_system_time(filetime_to_unix_ms(u64::from(entry.last_modified_date)))).flatten();
                        w.file(cx, &comps, &name, rd, modified)
                    }
                };
                match step {
                    Ok(()) => Ok(sevenz_rust2::EntryDecision::Continue),
                    Err(e) => {
                        failure = Some(e);
                        Ok(sevenz_rust2::EntryDecision::Stop)
                    }
                }
            });
            if let Some(e) = failure {
                return Err(e);
            }
            res.map_err(|e| damaged(e, archive))
        }
        Format::Tar | Format::TarGz | Format::TarBz2 | Format::TarXz => {
            let file = File::open(&ext).map_err(|e| FsError::io(e, archive))?;
            let len = file.metadata().map(|m| m.len()).unwrap_or(0);
            // progress follows the compressed input; the real size is unknown until the end
            let counter = Counting { inner: BufReader::new(file), read: Arc::new(std::sync::atomic::AtomicU64::new(0)) };
            let read = counter.read.clone();
            let input: Box<dyn Read> = match format {
                Format::TarGz => Box::new(flate2::read::MultiGzDecoder::new(counter)),
                Format::TarBz2 => Box::new(bzip2::read::MultiBzDecoder::new(counter)),
                Format::TarXz => Box::new(lzma_rust2::XzReader::new(counter, true)),
                _ => Box::new(counter),
            };
            check_space(&w.dest, if format == Format::Tar { len } else { 0 })?;
            cx.status.bytes_total = len;
            let mut tar = tar::Archive::new(input);
            for entry in tar.entries().map_err(|e| damaged(e, archive))? {
                if cx.cancelled() {
                    return Err(FsError::cancelled());
                }
                let mut entry = entry.map_err(|e| damaged(e, archive))?;
                let name = decode_name(&entry.path_bytes());
                let kind = entry.header().entry_type();
                let Some(comps) = components(&name) else {
                    w.skipped.push(name);
                    continue;
                };
                if kind.is_dir() {
                    w.dir(&comps)?;
                } else if kind.is_file() || kind == tar::EntryType::Continuous || kind == tar::EntryType::GNUSparse {
                    let modified = entry.header().mtime().ok().map(|s| UNIX_EPOCH + Duration::from_secs(s));
                    // bytes_done tracks the compressed position, so write through a sink counter
                    let before = cx.status.bytes_done;
                    w.file(cx, &comps, &name, &mut entry, modified)?;
                    cx.status.bytes_done = before.max(read.load(Ordering::Relaxed));
                    cx.tick(false);
                } else if kind.is_pax_global_extensions() || kind.is_pax_local_extensions() || kind.is_gnu_longname() || kind.is_gnu_longlink() {
                    // metadata records, handled by the tar reader
                } else {
                    // links, devices, fifos: never recreated
                    w.skipped.push(name);
                }
            }
            cx.status.bytes_done = len;
            Ok(())
        }
    }
}

struct Counting<R> {
    inner: R,
    read: Arc<std::sync::atomic::AtomicU64>,
}

impl<R: Read> Read for Counting<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.read.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }
}

/// Extracts one file of a browsed ZIP into AUREL's temp folder so it can be opened, and returns
/// its path. The copy is reused while the archive is unchanged.
pub fn extract_for_open(archive: &Path, inner: &str) -> FsResult<PathBuf> {
    use std::hash::{Hash, Hasher};
    let md = fs::metadata(to_extended(archive)?).map_err(|e| FsError::io(e, archive))?;
    let mut h = std::collections::hash_map::DefaultHasher::new();
    archive.to_string_lossy().to_lowercase().hash(&mut h);
    md.len().hash(&mut h);
    md.modified().ok().hash(&mut h);
    inner.to_lowercase().hash(&mut h);
    let dir = std::env::temp_dir().join("AUREL").join("open").join(format!("{:016x}", h.finish()));
    let comps = components(inner).filter(|c| !c.is_empty()).ok_or_else(|| err(ErrorKind::NotFound, "The item could not be found."))?;
    let target = dir.join(sanitize_component(comps.last().unwrap()));
    if let Ok(m) = fs::metadata(&target) {
        if m.is_file() {
            return Ok(target);
        }
    }
    fs::create_dir_all(&dir).map_err(|e| FsError::io(e, &dir))?;
    let idx = zip_index(archive)?;
    let wanted = inner_lower(inner);
    let e = idx.entries.iter().find(|e| e.lower == wanted && !e.is_dir).ok_or_else(|| err(ErrorKind::NotFound, "The item could not be found."))?;
    let mut zip = open_zip(archive)?;
    let mut f = zip.by_index(e.index).map_err(|e| damaged(e, archive))?;
    let partial = dir.join(format!("{}.aurel-partial", std::process::id()));
    let mut out = File::create(&partial).map_err(|e| FsError::io(e, &partial))?;
    let res = io::copy(&mut f.by_ref().take(e.size.saturating_add(1 << 20)), &mut out);
    drop(out);
    if let Err(err) = res {
        let _ = fs::remove_file(&partial);
        return Err(FsError::io(err, archive));
    }
    fs::rename(&partial, &target).map_err(|e| FsError::io(e, &target))?;
    // opened copies are read-only, so edits are not silently lost in a temp folder
    if let Ok(m) = fs::metadata(&target) {
        let mut p = m.permissions();
        p.set_readonly(true);
        let _ = fs::set_permissions(&target, p);
    }
    Ok(target)
}

/* ------------------------------------------------------------------ creating ZIP */

struct Item {
    abs: PathBuf,
    rel: String,
    dir: bool,
    size: u64,
    modified: Option<SystemTime>,
}

fn collect(abs: &Path, rel: String, skip: &Path, out: &mut Vec<Item>, skipped: &mut Vec<String>) -> FsResult<()> {
    let md = fs::symlink_metadata(abs).map_err(|e| FsError::io(e, abs))?;
    use std::os::windows::fs::MetadataExt;
    if md.file_attributes() & attr::REPARSE_POINT != 0 && md.is_dir() {
        // junctions and directory links are not followed (they may point anywhere)
        skipped.push(display_string(abs));
        return Ok(());
    }
    if abs == skip {
        return Ok(());
    }
    if md.is_dir() {
        out.push(Item { abs: abs.to_path_buf(), rel: format!("{rel}/"), dir: true, size: 0, modified: md.modified().ok() });
        let mut children: Vec<_> = fs::read_dir(abs).map_err(|e| FsError::io(e, abs))?.filter_map(|e| e.ok()).collect();
        children.sort_by_key(|e| e.file_name());
        for c in children {
            let name = c.file_name().to_string_lossy().into_owned();
            collect(&c.path(), format!("{rel}/{name}"), skip, out, skipped)?;
        }
    } else {
        out.push(Item { abs: abs.to_path_buf(), rel, dir: false, size: md.len(), modified: md.modified().ok() });
    }
    Ok(())
}

/// Compresses `sources` into a new ZIP in `dest_dir` named `name` (a free name is chosen if it
/// exists). Returns the path of the new archive.
pub fn create_zip(sources: &[PathBuf], dest_dir: &Path, name: &str, cancel: &AtomicBool, on_progress: &mut dyn FnMut(&Status)) -> FsResult<(PathBuf, Report)> {
    validate_name(name)?;
    let dest_ext = to_extended(dest_dir)?;
    let target = unique_child(&dest_ext, name);
    let partial = PathBuf::from(format!("{}.aurel-partial", target.display()));
    let mut items = Vec::new();
    let mut skipped = Vec::new();
    for s in sources {
        let abs = to_extended(s)?;
        let base = abs.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "item".into());
        collect(&abs, base, &partial, &mut items, &mut skipped)?;
    }
    let total: u64 = items.iter().map(|i| i.size).sum();
    check_space(&dest_ext, total)?;
    let mut cx = Ctx { cancel, status: Status { bytes_total: total, items_total: items.iter().filter(|i| !i.dir).count() as u64, ..Default::default() }, on_progress, last_emit: std::time::Instant::now() };
    cx.tick(true);

    let file = File::options().write(true).create_new(true).open(&partial).map_err(|e| FsError::io(e, &partial))?;
    let res = (|| -> FsResult<u64> {
        let mut zip = zip::ZipWriter::new(io::BufWriter::new(file));
        let mut done = 0u64;
        for it in &items {
            if cx.cancelled() {
                return Err(FsError::cancelled());
            }
            let mut opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated)
                .large_file(it.size >= 0xFFFF_0000);
            if let Some(t) = it.modified {
                opts = opts.last_modified_time(zip_time_from(t));
            }
            let zerr = |e: zip::result::ZipError| err(ErrorKind::Io, format!("Couldn't write the archive: {e}")).with_path(&target);
            if it.dir {
                zip.add_directory(it.rel.clone(), opts).map_err(zerr)?;
                continue;
            }
            cx.status.current = it.rel.clone();
            zip.start_file(it.rel.clone(), opts).map_err(zerr)?;
            let mut f = File::open(&it.abs).map_err(|e| FsError::io(e, &it.abs))?;
            let mut buf = vec![0u8; 1 << 20];
            loop {
                if cx.cancelled() {
                    return Err(FsError::cancelled());
                }
                let n = f.read(&mut buf).map_err(|e| FsError::io(e, &it.abs))?;
                if n == 0 {
                    break;
                }
                zip.write_all(&buf[..n]).map_err(|e| FsError::io(e, &target))?;
                cx.status.bytes_done += n as u64;
                cx.tick(false);
            }
            done += 1;
            cx.status.items_done = done;
        }
        let mut w = zip.finish().map_err(|e| err(ErrorKind::Io, format!("Couldn't write the archive: {e}")).with_path(&target))?;
        w.flush().map_err(|e| FsError::io(e, &target))?;
        Ok(done)
    })();
    match res {
        Ok(done) => {
            aurel_fs::ops::move_no_replace(&partial, &target).map_err(|e| {
                let _ = fs::remove_file(&partial);
                FsError::io(e, &target)
            })?;
            cx.tick(true);
            Ok((target.clone(), Report { created: vec![display_string(&target)], completed: done, skipped, cancelled: false }))
        }
        Err(e) => {
            let _ = fs::remove_file(&partial);
            if e.kind == ErrorKind::Cancelled {
                return Ok((target, Report { created: vec![], completed: 0, skipped, cancelled: true }));
            }
            Err(e)
        }
    }
}

