//! Launching files: open, open with, properties, run as administrator.

use crate::com::wide;
use aurel_fs::{ErrorKind, FsError, FsResult};
use std::path::Path;
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Shell::{
    SHOpenWithDialog, ShellExecuteExW, OAIF_ALLOW_REGISTRATION, OAIF_EXEC, OAIF_REGISTER_EXT, OPENASINFO,
    SEE_MASK_FLAG_NO_UI, SEE_MASK_INVOKEIDLIST, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

fn exec(path: &Path, verb: Option<&str>, owner: Option<HWND>, mask: u32) -> FsResult<()> {
    let file = HSTRING::from(aurel_fs::path::display_string(path).as_str());
    let dir = path.parent().map(|p| HSTRING::from(p.as_os_str())).unwrap_or_default();
    let verb_w = verb.map(wide);
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: mask | SEE_MASK_NOASYNC,
        hwnd: owner.unwrap_or_default(),
        lpVerb: verb_w.as_ref().map(|v| PCWSTR(v.as_ptr())).unwrap_or(PCWSTR::null()),
        lpFile: PCWSTR(file.as_ptr()),
        lpDirectory: PCWSTR(dir.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    unsafe { ShellExecuteExW(&mut info) }.map_err(|e| {
        let code = e.code().0 as u32 & 0xFFFF;
        if code == 1223 {
            FsError::cancelled()
        } else if code == 1155 {
            FsError::new(ErrorKind::Unsupported, "No application is associated with this file.").with_path(path)
        } else {
            FsError::win32(code, path)
        }
    })
}

/// Opens with the default handler (same as a double-click in Explorer).
pub fn open(path: &Path, owner: Option<HWND>) -> FsResult<()> {
    exec(path, None, owner, 0)
}

pub fn open_verb(path: &Path, verb: &str, owner: Option<HWND>) -> FsResult<()> {
    exec(path, Some(verb), owner, SEE_MASK_INVOKEIDLIST)
}

/// Runs an executable elevated (UAC prompt). The UI itself never runs elevated.
pub fn run_as_admin(path: &Path, owner: Option<HWND>) -> FsResult<()> {
    exec(path, Some("runas"), owner, 0)
}

/// Native Windows Properties sheet (with Security, Details, Previous Versions … tabs).
pub fn properties(path: &Path, owner: Option<HWND>) -> FsResult<()> {
    exec(path, Some("properties"), owner, SEE_MASK_INVOKEIDLIST | SEE_MASK_FLAG_NO_UI)
}

/// Native "Open with" chooser.
pub fn open_with(path: &Path, owner: Option<HWND>) -> FsResult<()> {
    let file = HSTRING::from(aurel_fs::path::display_string(path).as_str());
    let info = OPENASINFO {
        pcszFile: PCWSTR(file.as_ptr()),
        pcszClass: PCWSTR::null(),
        oaifInFlags: OAIF_ALLOW_REGISTRATION | OAIF_REGISTER_EXT | OAIF_EXEC,
    };
    unsafe { SHOpenWithDialog(owner, &info) }.map_err(|e| {
        if e.code().0 as u32 & 0xFFFF == 1223 {
            FsError::cancelled()
        } else {
            FsError::new(ErrorKind::Shell, e.message()).with_path(path)
        }
    })
}

/// Opens a location in Windows Explorer (escape hatch for shell folders AUREL can't show yet).
pub fn open_in_explorer(path: &Path) -> FsResult<()> {
    std::process::Command::new("explorer.exe")
        .arg(format!("/select,{}", aurel_fs::path::display_string(path)))
        .spawn()
        .map(|_| ())
        .map_err(|e| FsError::io(e, path))
}
