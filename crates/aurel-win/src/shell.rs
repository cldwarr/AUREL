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

/// Opens an address in the program Windows has for it. The caller checks what kind of address it is.
pub fn open_url(url: &str) -> FsResult<()> {
    let file = HSTRING::from(url);
    let mut info = SHELLEXECUTEINFOW { cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32, fMask: SEE_MASK_NOASYNC, lpFile: PCWSTR(file.as_ptr()), nShow: SW_SHOWNORMAL.0, ..Default::default() };
    unsafe { ShellExecuteExW(&mut info) }.map_err(|e| FsError::new(ErrorKind::Shell, e.message()))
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

/// Ejects a removable drive, a disc or a mounted disc image. The shell itself says when it is in use.
pub fn eject(root: &Path, owner: Option<HWND>) -> FsResult<()> {
    exec(root, Some("eject"), owner, SEE_MASK_INVOKEIDLIST)
}

/// One Properties sheet for several items (totals, shared attributes), as Explorer shows it.
pub fn properties_multi(paths: &[std::path::PathBuf]) -> FsResult<()> {
    let data = crate::dragdrop::data_object(paths)?;
    unsafe { windows::Win32::UI::Shell::SHMultiFileProperties(&data, 0) }.map_err(|e| FsError::new(ErrorKind::Shell, e.message()))
}

/// Where a shortcut (`.lnk`) points.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkTarget {
    /// Empty for targets outside the file system (Control Panel items, apps from the Store …).
    pub path: String,
    pub is_dir: bool,
    pub exists: bool,
    pub arguments: String,
}

/// Reads a shortcut without "resolving" it (no searching for moved targets, no UI). Must run on
/// an STA thread.
pub fn read_link(path: &Path) -> FsResult<LinkTarget> {
    use windows::Win32::System::Com::{CoCreateInstance, IPersistFile, CLSCTX_INPROC_SERVER, STGM_READ};
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink, SLGP_UNCPRIORITY};
    use windows::core::Interface;
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).map_err(|e| FsError::new(ErrorKind::Shell, e.message()))?;
        let file: IPersistFile = link.cast().map_err(|e| FsError::new(ErrorKind::Shell, e.message()))?;
        file.Load(&HSTRING::from(path.as_os_str()), STGM_READ).map_err(|e| FsError::new(ErrorKind::Shell, e.message()).with_path(path))?;
        let mut buf = vec![0u16; 32_768];
        let _ = link.GetPath(&mut buf, std::ptr::null_mut(), SLGP_UNCPRIORITY.0 as u32);
        let n = buf.iter().position(|&c| c == 0).unwrap_or(0);
        let target = String::from_utf16_lossy(&buf[..n]);
        let mut args = vec![0u16; 4096];
        let _ = link.GetArguments(&mut args);
        let an = args.iter().position(|&c| c == 0).unwrap_or(0);
        let md = (!target.is_empty()).then(|| std::fs::metadata(&target).ok()).flatten();
        Ok(LinkTarget { is_dir: md.as_ref().is_some_and(|m| m.is_dir()), exists: md.is_some(), path: target, arguments: String::from_utf16_lossy(&args[..an]) })
    }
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

/* ------------------------------------------------------------------ elevated retry */

/// Operations that can be retried with administrator rights after "Access denied".
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ElevatedOp {
    Copy,
    Move,
    Recycle,
    Delete,
    Rename,
    NewFolder,
}

/// Runs one operation through the Shell's copy engine with administrator rights: Windows shows
/// the UAC prompt and does the work in its elevated broker; AUREL itself never runs elevated.
/// Conflicts are asked about in Windows' own dialog (nothing is overwritten silently), and the
/// protected-folder policy still applies.
pub fn elevated(op: ElevatedOp, paths: &[std::path::PathBuf], dest: Option<&Path>, name: Option<&str>, owner: Option<HWND>) -> FsResult<()> {
    use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
    use windows::Win32::UI::Shell::{
        FileOperation, IFileOperation, IShellItem, SHCreateItemFromParsingName, FILEOPERATION_FLAGS, FOFX_RECYCLEONDELETE, FOFX_REQUIREELEVATION,
        FOFX_SHOWELEVATIONPROMPT, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOCONFIRMMKDIR, FOF_RENAMEONCOLLISION, FOF_WANTNUKEWARNING,
    };
    let shell_err = |e: windows::core::Error| {
        if e.code().0 as u32 == 0x8007_04C7 {
            FsError::cancelled()
        } else {
            FsError::new(ErrorKind::Shell, e.message())
        }
    };
    if matches!(op, ElevatedOp::Move | ElevatedOp::Recycle | ElevatedOp::Delete | ElevatedOp::Rename) {
        for p in paths {
            aurel_fs::policy::check_destructive(p)?;
        }
    }
    let item = |p: &Path| -> FsResult<IShellItem> {
        unsafe { SHCreateItemFromParsingName(&HSTRING::from(aurel_fs::path::display_string(p).as_str()), None) }
            .map_err(|e| FsError::new(ErrorKind::NotFound, e.message()).with_path(p))
    };
    let mut flags = FOF_NOCONFIRMMKDIR.0 | FOFX_SHOWELEVATIONPROMPT.0 | FOFX_REQUIREELEVATION.0;
    match op {
        // AUREL asked before deleting; the shell must not ask again
        ElevatedOp::Recycle => flags |= FOF_ALLOWUNDO.0 | FOFX_RECYCLEONDELETE.0 | FOF_WANTNUKEWARNING.0 | FOF_NOCONFIRMATION.0,
        ElevatedOp::Delete => flags |= FOF_NOCONFIRMATION.0,
        ElevatedOp::NewFolder => flags |= FOF_RENAMEONCOLLISION.0,
        ElevatedOp::Copy | ElevatedOp::Move | ElevatedOp::Rename => flags |= FOF_ALLOWUNDO.0,
    }
    unsafe {
        let fo: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL).map_err(shell_err)?;
        fo.SetOperationFlags(FILEOPERATION_FLAGS(flags)).map_err(shell_err)?;
        if let Some(h) = owner {
            let _ = fo.SetOwnerWindow(h);
        }
        let need_dest = || dest.ok_or_else(|| FsError::new(ErrorKind::InvalidName, "No destination folder."));
        match op {
            ElevatedOp::Copy | ElevatedOp::Move => {
                let to = item(need_dest()?)?;
                for p in paths {
                    let it = item(p)?;
                    if op == ElevatedOp::Copy {
                        fo.CopyItem(&it, &to, PCWSTR::null(), None).map_err(shell_err)?;
                    } else {
                        fo.MoveItem(&it, &to, PCWSTR::null(), None).map_err(shell_err)?;
                    }
                }
            }
            ElevatedOp::Recycle | ElevatedOp::Delete => {
                for p in paths {
                    fo.DeleteItem(&item(p)?, None).map_err(shell_err)?;
                }
            }
            ElevatedOp::Rename => {
                let name = name.ok_or_else(|| FsError::new(ErrorKind::InvalidName, "No new name."))?;
                aurel_fs::path::validate_name(name)?;
                let p = paths.first().ok_or_else(|| FsError::new(ErrorKind::NotFound, "Nothing to rename."))?;
                fo.RenameItem(&item(p)?, &HSTRING::from(name), None).map_err(shell_err)?;
            }
            ElevatedOp::NewFolder => {
                let name = name.unwrap_or("New folder");
                aurel_fs::path::validate_name(name)?;
                let dir = item(need_dest()?)?;
                fo.NewItem(&dir, windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_DIRECTORY.0, &HSTRING::from(name), PCWSTR::null(), None)
                    .map_err(shell_err)?;
            }
        }
        fo.PerformOperations().map_err(shell_err)?;
        if fo.GetAnyOperationsAborted().map(|b| b.as_bool()).unwrap_or(false) {
            return Err(FsError::cancelled());
        }
    }
    Ok(())
}
