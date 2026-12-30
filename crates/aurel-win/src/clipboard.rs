//! File clipboard interoperable with Explorer and any other file manager:
//! `CF_HDROP` (file list) + `Preferred DropEffect` (copy vs. cut).

use crate::com::wide;
use aurel_fs::{ErrorKind, FsError, FsResult};
use std::os::windows::ffi::OsStrExt;
use std::path::PathBuf;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{GlobalFree, HANDLE, HGLOBAL, HWND, POINT};
use windows::Win32::System::DataExchange::{
    CloseClipboard, EmptyClipboard, GetClipboardSequenceNumber, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard,
    RegisterClipboardFormatW, SetClipboardData,
};
use windows::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE, GMEM_ZEROINIT};
use windows::Win32::System::Ole::CF_HDROP;
use windows::Win32::UI::Shell::{DragQueryFileW, DROPFILES, HDROP};

const DROPEFFECT_COPY: u32 = 1;
const DROPEFFECT_MOVE: u32 = 2;

fn effect_format() -> u32 {
    let name = wide("Preferred DropEffect");
    unsafe { RegisterClipboardFormatW(PCWSTR(name.as_ptr())) }
}

struct Opened;
impl Opened {
    fn open(owner: Option<HWND>) -> FsResult<Self> {
        // Another application may hold the clipboard for a moment: retry briefly.
        for _ in 0..20 {
            if unsafe { OpenClipboard(owner) }.is_ok() {
                return Ok(Opened);
            }
            std::thread::sleep(std::time::Duration::from_millis(15));
        }
        Err(FsError::new(ErrorKind::Busy, "The clipboard is being used by another application."))
    }
}
impl Drop for Opened {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseClipboard();
        }
    }
}

fn alloc_bytes(bytes: &[u8]) -> FsResult<HGLOBAL> {
    unsafe {
        let h = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, bytes.len())
            .map_err(|_| FsError::new(ErrorKind::Io, "Out of memory"))?;
        let p = GlobalLock(h) as *mut u8;
        if p.is_null() {
            let _ = GlobalFree(Some(h));
            return Err(FsError::new(ErrorKind::Io, "GlobalLock failed"));
        }
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), p, bytes.len());
        let _ = GlobalUnlock(h);
        Ok(h)
    }
}

/// Puts files on the clipboard. `cut = true` marks them for move (Explorer shows them dimmed).
pub fn set_files(paths: &[PathBuf], cut: bool, owner: Option<HWND>) -> FsResult<()> {
    // DROPFILES header followed by a double-NUL-terminated list of wide paths.
    let header = std::mem::size_of::<DROPFILES>();
    let mut list: Vec<u16> = Vec::new();
    for p in paths {
        let disp = aurel_fs::path::display_path(p);
        list.extend(disp.as_os_str().encode_wide());
        list.push(0);
    }
    list.push(0);
    let df = DROPFILES { pFiles: header as u32, pt: POINT::default(), fNC: false.into(), fWide: true.into() };
    let mut bytes = Vec::with_capacity(header + list.len() * 2);
    bytes.extend_from_slice(unsafe { std::slice::from_raw_parts(&df as *const _ as *const u8, header) });
    for u in &list {
        bytes.extend_from_slice(&u.to_le_bytes());
    }
    let effect = if cut { DROPEFFECT_MOVE } else { DROPEFFECT_COPY };

    let _guard = Opened::open(owner)?;
    unsafe {
        EmptyClipboard().map_err(|_| FsError::new(ErrorKind::Io, "Could not clear the clipboard"))?;
        let h = alloc_bytes(&bytes)?;
        if SetClipboardData(CF_HDROP.0 as u32, Some(HANDLE(h.0))).is_err() {
            let _ = GlobalFree(Some(h));
            return Err(FsError::new(ErrorKind::Io, "Could not set clipboard data"));
        }
        let e = alloc_bytes(&effect.to_le_bytes())?;
        if SetClipboardData(effect_format(), Some(HANDLE(e.0))).is_err() {
            let _ = GlobalFree(Some(e));
        }
    }
    Ok(())
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct ClipboardFiles {
    pub paths: Vec<String>,
    pub cut: bool,
    pub sequence: u32,
}

// Keep AUREL's original parsing names across windows while the system clipboard
// still contains our delayed-rendering Shell data object.
static VIRTUAL: parking_lot::Mutex<Option<ClipboardFiles>> = parking_lot::Mutex::new(None);

pub(crate) fn virtual_data(paths: &[String], cut: bool) -> FsResult<windows::Win32::System::Com::IDataObject> {
    use windows::Win32::System::Com::{STGMEDIUM, STGMEDIUM_0, TYMED_HGLOBAL};
    let ids = paths.iter().map(|p| PathBuf::from(p.strip_prefix("::shell:").unwrap_or(p))).collect::<Vec<_>>();
    let data = crate::dragdrop::data_object(&ids)?;
    unsafe {
        let effect = if cut { DROPEFFECT_MOVE } else { DROPEFFECT_COPY };
        let memory = alloc_bytes(&effect.to_le_bytes())?;
        let medium = STGMEDIUM { tymed: TYMED_HGLOBAL.0 as _, u: STGMEDIUM_0 { hGlobal: memory }, ..Default::default() };
        if let Err(e) = data.SetData(&crate::incoming::format_etc(effect_format() as u16), &medium, true) {
            let _ = GlobalFree(Some(memory));
            if cut { return Err(crate::menu::err(e)); }
        }
    }
    Ok(data)
}

pub fn set_virtual(paths: Vec<String>, cut: bool) -> FsResult<()> {
    let data = virtual_data(&paths, cut)?;
    unsafe {
        windows::Win32::System::Ole::OleSetClipboard(&data).map_err(crate::menu::err)?;
        let sequence = GetClipboardSequenceNumber();
        *VIRTUAL.lock() = Some(ClipboardFiles { paths, cut, sequence });
    }
    Ok(())
}

fn still_current(sequence: u32, current: u32) -> bool {
    sequence != 0 && sequence == current
}

pub fn clear_cut(sequence: u32) -> FsResult<bool> {
    let _guard = Opened::open(None)?;
    unsafe {
        if !still_current(sequence, GetClipboardSequenceNumber()) { return Ok(false); }
        EmptyClipboard().map_err(crate::menu::err)?;
    }
    Ok(true)
}

pub fn read_virtual() -> FsResult<Option<ClipboardFiles>> {
    use windows::Win32::System::Ole::OleGetClipboard;
    use windows::Win32::UI::Shell::{CFSTR_FILEDESCRIPTORW, CFSTR_FILEDESCRIPTORA, CFSTR_SHELLIDLIST};
    unsafe {
        let has = |name| IsClipboardFormatAvailable(RegisterClipboardFormatW(name)).is_ok();
        if !has(CFSTR_FILEDESCRIPTORW) && !has(CFSTR_FILEDESCRIPTORA) && !has(CFSTR_SHELLIDLIST) {
            return Ok(None);
        }
        let data = OleGetClipboard().map_err(crate::menu::err)?;
        let paths = crate::incoming::zip_paths(&data).unwrap_or_default();
        Ok(Some(ClipboardFiles { paths, cut: false, sequence: GetClipboardSequenceNumber() }))
    }
}

/// Reads files placed on the clipboard by AUREL, Explorer or any other application.
pub fn get_files(owner: Option<HWND>) -> FsResult<Option<ClipboardFiles>> {
    let _guard = Opened::open(owner)?;
    let sequence = unsafe { GetClipboardSequenceNumber() };
    {
        let mut cached = VIRTUAL.lock();
        if let Some(entry) = cached.as_ref().filter(|v| still_current(v.sequence, sequence)) {
            return Ok(Some(entry.clone()));
        }
        *cached = None;
    }
    if unsafe { IsClipboardFormatAvailable(CF_HDROP.0 as u32) }.is_err() {
        return Ok(None);
    }
    unsafe {
        let Ok(h) = GetClipboardData(CF_HDROP.0 as u32) else { return Ok(None) };
        let hdrop = HDROP(h.0);
        let count = DragQueryFileW(hdrop, u32::MAX, None);
        let mut paths = Vec::with_capacity(count as usize);
        for i in 0..count {
            let len = DragQueryFileW(hdrop, i, None) as usize;
            let mut buf = vec![0u16; len + 1];
            DragQueryFileW(hdrop, i, Some(&mut buf));
            paths.push(String::from_utf16_lossy(&buf[..len]));
        }
        let mut cut = false;
        if let Ok(eh) = GetClipboardData(effect_format()) {
            let g = HGLOBAL(eh.0);
            let p = GlobalLock(g) as *const u32;
            if !p.is_null() {
                cut = *p & DROPEFFECT_MOVE != 0;
                let _ = GlobalUnlock(g);
            }
        }
        Ok(Some(ClipboardFiles { paths, cut, sequence: GetClipboardSequenceNumber() }))
    }
}

pub fn has_files() -> bool {
    unsafe { IsClipboardFormatAvailable(CF_HDROP.0 as u32) }.is_ok()
}

/// Plain text (Copy path).
pub fn set_text(text: &str, owner: Option<HWND>) -> FsResult<()> {
    const CF_UNICODETEXT: u32 = 13;
    let w = wide(text);
    let bytes: Vec<u8> = w.iter().flat_map(|u| u.to_le_bytes()).collect();
    let _guard = Opened::open(owner)?;
    unsafe {
        EmptyClipboard().map_err(|_| FsError::new(ErrorKind::Io, "Could not clear the clipboard"))?;
        let h = alloc_bytes(&bytes)?;
        if SetClipboardData(CF_UNICODETEXT, Some(HANDLE(h.0))).is_err() {
            let _ = GlobalFree(Some(h));
            return Err(FsError::new(ErrorKind::Io, "Could not set clipboard text"));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_or_unknown_clipboard_cannot_be_reused_or_cleared() {
        assert!(still_current(11, 11));
        assert!(!still_current(11, 12));
        assert!(!still_current(0, 0));
    }

    #[test]
    #[ignore = "replaces the user's clipboard; run with --include-ignored"]
    fn roundtrip_cut_and_copy() {
        let t = tempfile::tempdir().unwrap();
        let a = t.path().join("файл α.txt");
        let b = t.path().join("b.txt");
        std::fs::write(&a, b"").unwrap();
        std::fs::write(&b, b"").unwrap();
        set_files(&[a.clone(), b.clone()], true, None).unwrap();
        let got = get_files(None).unwrap().unwrap();
        assert!(got.cut);
        assert_eq!(got.paths, vec![a.to_string_lossy().to_string(), b.to_string_lossy().to_string()]);
        set_files(&[a.clone()], false, None).unwrap();
        let got = get_files(None).unwrap().unwrap();
        assert!(!got.cut);
        assert_eq!(got.paths.len(), 1);
        set_text("hello", None).unwrap();
        assert!(get_files(None).unwrap().is_none());
    }
}
