//! Places that are not plain file-system folders: shares of a network server, computers in the
//! Network folder, and devices that only exist in the shell namespace (phones and cameras over
//! MTP). Shell items are addressed by their absolute parsing name; copies go through
//! IFileOperation, which is the only API that can read from and write to MTP devices.
//! Everything except `net_shares` must run on an STA thread.

use aurel_fs::{ErrorKind, FsError, FsResult};
use serde::Serialize;
use std::path::Path;
use windows::core::{Interface, GUID, HSTRING, PCWSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::NetworkManagement::NetManagement::NetApiBufferFree;
use windows::Win32::Storage::FileSystem::{NetShareEnum, SHARE_INFO_1};
use windows::Win32::System::Com::{CoCreateInstance, CoTaskMemFree, CLSCTX_ALL};
use windows::Win32::Foundation::PROPERTYKEY;
use windows::Win32::System::SystemServices::{SFGAO_FILESYSTEM, SFGAO_FOLDER, SFGAO_STREAM};
use windows::Win32::UI::Shell::{
    BHID_EnumItems, FileOperation, FOLDERID_ComputerFolder, FOLDERID_NetworkFolder, IEnumShellItems, IFileOperation, IShellItem, IShellItem2, SHCreateItemFromParsingName,
    SHGetKnownFolderItem, FOF_ALLOWUNDO, FOF_NOCONFIRMMKDIR, KF_FLAG_DEFAULT, SIGDN, SIGDN_DESKTOPABSOLUTEPARSING,
    SIGDN_NORMALDISPLAY,
};

fn shell_err(e: windows::core::Error) -> FsError {
    let kind = match e.code().0 as u32 {
        0x8007_0002 | 0x8007_0003 => ErrorKind::NotFound,
        0x8007_0005 => ErrorKind::PermissionDenied,
        0x8007_04C7 => ErrorKind::Cancelled,
        _ => ErrorKind::Shell,
    };
    FsError::new(kind, e.message())
}

/* ---------------- network shares ---------------- */

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Share {
    pub name: String,
    /// `\\server\name`
    pub path: String,
    pub remark: String,
    /// Administrative / hidden shares (`C$`, `ADMIN$`, …).
    pub hidden: bool,
    /// Printers and IPC aren't folders.
    pub is_disk: bool,
}

/// Shares a server offers (`server` without leading backslashes). Uses the current Windows
/// credentials, like Explorer.
pub fn net_shares(server: &str) -> FsResult<Vec<Share>> {
    let server = server.trim_start_matches('\\').trim_end_matches('\\');
    if server.is_empty() || server.contains(['\\', '/']) {
        return Err(FsError::new(ErrorKind::InvalidName, "Not a server name."));
    }
    let name = HSTRING::from(format!(r"\\{server}"));
    let mut out = Vec::new();
    unsafe {
        let mut buf: *mut u8 = std::ptr::null_mut();
        let (mut read, mut total) = (0u32, 0u32);
        let r = NetShareEnum(&name, 1, &mut buf, u32::MAX, &mut read, &mut total, None);
        if r != 0 {
            if !buf.is_null() {
                let _ = NetApiBufferFree(Some(buf as _));
            }
            let e = windows::core::Error::from(windows::core::HRESULT::from_win32(r));
            let kind = match r {
                5 => ErrorKind::PermissionDenied,
                53 | 1722 | 2114 => ErrorKind::NotFound,
                _ => ErrorKind::Io,
            };
            return Err(FsError::new(kind, e.message()).with_path(Path::new(&format!(r"\\{server}"))));
        }
        let items = std::slice::from_raw_parts(buf as *const SHARE_INFO_1, read as usize);
        for s in items {
            let n = s.shi1_netname.to_string().unwrap_or_default();
            let kind = s.shi1_type.0 & 0xFF;
            out.push(Share {
                path: format!(r"\\{server}\{n}"),
                hidden: n.ends_with('$') || s.shi1_type.0 & 0x8000_0000 != 0,
                is_disk: kind == 0,
                remark: s.shi1_remark.to_string().unwrap_or_default(),
                name: n,
            });
        }
        let _ = NetApiBufferFree(Some(buf as _));
    }
    out.sort_by_key(|s| (s.hidden, s.name.to_lowercase()));
    Ok(out)
}

/* ---------------- shell items ---------------- */

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShellItem {
    pub name: String,
    /// Absolute parsing name: the item's address (a normal path for file-system items).
    pub id: String,
    pub is_folder: bool,
    /// Backed by a real path that the normal file functions can use.
    pub is_file_system: bool,
    /// -1 when unknown (folders, some devices)
    pub size: i64,
    /// Unix ms, 0 when unknown
    pub modified: i64,
}

const PKEY_SIZE: PROPERTYKEY = PROPERTYKEY { fmtid: GUID::from_u128(0xB725F130_47EF_101A_A5F1_02608C9EEBAC), pid: 12 };
const PKEY_DATE_MODIFIED: PROPERTYKEY = PROPERTYKEY { fmtid: GUID::from_u128(0xB725F130_47EF_101A_A5F1_02608C9EEBAC), pid: 14 };

fn display(item: &IShellItem, how: SIGDN) -> String {
    unsafe {
        match item.GetDisplayName(how) {
            Ok(p) => {
                let s = p.to_string().unwrap_or_default();
                CoTaskMemFree(Some(p.0 as _));
                s
            }
            Err(_) => String::new(),
        }
    }
}

fn describe(item: &IShellItem) -> ShellItem {
    unsafe {
        let attrs = item.GetAttributes(SFGAO_FOLDER | SFGAO_FILESYSTEM | SFGAO_STREAM).unwrap_or_default();
        // ZIP files report both FOLDER and STREAM: they are files here
        let is_folder = attrs.0 & SFGAO_FOLDER.0 != 0 && attrs.0 & SFGAO_STREAM.0 == 0;
        let (mut size, mut modified) = (-1i64, 0i64);
        if let Ok(i2) = item.cast::<IShellItem2>() {
            if !is_folder {
                if let Ok(s) = i2.GetUInt64(&PKEY_SIZE) {
                    size = s as i64;
                }
            }
            if let Ok(ft) = i2.GetFileTime(&PKEY_DATE_MODIFIED) {
                let t = ((ft.dwHighDateTime as i64) << 32) | ft.dwLowDateTime as i64;
                if t > 0 {
                    modified = (t - 116_444_736_000_000_000) / 10_000;
                }
            }
        }
        ShellItem { name: display(item, SIGDN_NORMALDISPLAY), id: display(item, SIGDN_DESKTOPABSOLUTEPARSING), is_folder, is_file_system: attrs.0 & SFGAO_FILESYSTEM.0 != 0, size, modified }
    }
}

fn item_of(id: &str) -> FsResult<IShellItem> {
    unsafe { SHCreateItemFromParsingName(&HSTRING::from(id), None) }.map_err(|e| shell_err(e).with_path(Path::new(id)))
}

fn children(folder: &IShellItem) -> FsResult<Vec<ShellItem>> {
    let mut out = Vec::new();
    unsafe {
        let en: IEnumShellItems = folder.BindToHandler(None, &BHID_EnumItems).map_err(shell_err)?;
        loop {
            let mut got = [None];
            let mut n = 0u32;
            if en.Next(&mut got, Some(&mut n)).is_err() || n == 0 {
                break;
            }
            if let Some(it) = got[0].take() {
                out.push(describe(&it));
            }
        }
    }
    Ok(out)
}

/// Describes one item.
pub fn info(id: &str) -> FsResult<ShellItem> {
    Ok(describe(&item_of(id)?))
}

/// Contents of a shell folder.
pub fn list(id: &str) -> FsResult<Vec<ShellItem>> {
    children(&item_of(id)?)
}

/// The containing folder (None at the top of the namespace).
pub fn parent(id: &str) -> FsResult<Option<ShellItem>> {
    unsafe { Ok(item_of(id)?.GetParent().ok().map(|p| describe(&p))) }
}

/// Phones, cameras and other devices under This PC that have no drive letter.
pub fn devices() -> FsResult<Vec<ShellItem>> {
    let pc: IShellItem = unsafe { SHGetKnownFolderItem(&FOLDERID_ComputerFolder, KF_FLAG_DEFAULT, None) }.map_err(shell_err)?;
    Ok(children(&pc)?.into_iter().filter(|i| i.is_folder && !i.is_file_system).collect())
}

/// Computers and media devices Windows found on the network (needs network discovery; can take
/// several seconds).
pub fn network_computers() -> FsResult<Vec<ShellItem>> {
    let net: IShellItem = unsafe { SHGetKnownFolderItem(&FOLDERID_NetworkFolder, KF_FLAG_DEFAULT, None) }.map_err(shell_err)?;
    Ok(children(&net)?.into_iter().filter(|i| i.is_folder).collect())
}

/// Copies (or moves) items into a folder through the shell, which shows its own progress and
/// conflict dialogs. Works across devices: phone ↔ disk, disk ↔ phone.
pub fn transfer(ids: &[String], dest: &str, move_items: bool, owner: Option<HWND>) -> FsResult<bool> {
    unsafe {
        let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL).map_err(shell_err)?;
        op.SetOperationFlags(FOF_NOCONFIRMMKDIR | FOF_ALLOWUNDO).map_err(shell_err)?;
        if let Some(h) = owner {
            let _ = op.SetOwnerWindow(h);
        }
        let to = item_of(dest)?;
        for id in ids {
            let it = item_of(id)?;
            if move_items {
                op.MoveItem(&it, &to, PCWSTR::null(), None).map_err(shell_err)?;
            } else {
                op.CopyItem(&it, &to, PCWSTR::null(), None).map_err(shell_err)?;
            }
        }
        op.PerformOperations().map_err(shell_err)?;
        Ok(!op.GetAnyOperationsAborted().map(|b| b.as_bool()).unwrap_or(false))
    }
}

/// Deletes items through the shell (on devices without a Recycle Bin they are gone for good;
/// the shell asks first).
pub fn delete(ids: &[String], owner: Option<HWND>) -> FsResult<bool> {
    unsafe {
        let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL).map_err(shell_err)?;
        op.SetOperationFlags(FOF_ALLOWUNDO).map_err(shell_err)?;
        if let Some(h) = owner {
            let _ = op.SetOwnerWindow(h);
        }
        for id in ids {
            op.DeleteItem(&item_of(id)?, None).map_err(shell_err)?;
        }
        op.PerformOperations().map_err(shell_err)?;
        Ok(!op.GetAnyOperationsAborted().map(|b| b.as_bool()).unwrap_or(false))
    }
}

/// Creates a folder inside a shell folder.
pub fn new_folder(dest: &str, name: &str, owner: Option<HWND>) -> FsResult<()> {
    use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_DIRECTORY;
    unsafe {
        let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL).map_err(shell_err)?;
        if let Some(h) = owner {
            let _ = op.SetOwnerWindow(h);
        }
        op.NewItem(&item_of(dest)?, FILE_ATTRIBUTE_DIRECTORY.0, &HSTRING::from(name), PCWSTR::null(), None).map_err(shell_err)?;
        op.PerformOperations().map_err(shell_err)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "needs an interactive Windows desktop; run locally with --include-ignored"]
    fn browse_and_copy_through_the_shell() {
        crate::com::init_sta();
        // a real folder through the shell namespace
        let t = tempfile::tempdir().unwrap();
        std::fs::write(t.path().join("a.txt"), b"12345").unwrap();
        std::fs::create_dir(t.path().join("sub")).unwrap();
        let root = t.path().to_string_lossy().to_string();
        let mut l = list(&root).unwrap();
        l.sort_by(|a, b| a.name.cmp(&b.name));
        assert_eq!(l.len(), 2, "{l:?}");
        let file = l.iter().find(|i| !i.is_folder).unwrap();
        assert_eq!(file.size, 5);
        assert!(file.modified > 0 && file.is_file_system);
        assert!(l.iter().any(|i| i.is_folder && i.name == "sub"));
        assert!(parent(&file.id).unwrap().unwrap().id.eq_ignore_ascii_case(&root));
        // copy through IFileOperation, then delete
        let dest = t.path().join("sub").to_string_lossy().to_string();
        assert!(transfer(&[file.id.clone()], &dest, false, None).unwrap());
        assert_eq!(std::fs::read(t.path().join("sub\\a.txt")).unwrap(), b"12345");
        new_folder(&dest, "новая", None).unwrap();
        assert!(t.path().join("sub\\новая").is_dir());
        // This PC lists without error (devices may be empty)
        let d = devices().unwrap();
        eprintln!("devices: {d:?}");
        // the This PC folder itself, a non-file-system item
        let pc = list("::{20D04FE0-3AEA-1069-A2D8-08002B30309D}").unwrap();
        assert!(pc.iter().any(|i| i.is_file_system && i.id.len() <= 3), "{pc:?}");
    }

    #[test]
    #[ignore = "needs the Server service; run locally with --include-ignored"]
    fn local_shares() {
        let s = net_shares("localhost");
        eprintln!("{s:?}");
        assert!(net_shares("a\\b").is_err());
    }
}
