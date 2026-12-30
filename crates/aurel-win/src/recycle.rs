//! The real Windows Recycle Bin, through the Shell (`IFileOperation`, shell namespace).

use crate::com::{take_pwstr, wide};
use aurel_fs::{ErrorKind, FsError, FsResult};
use serde::Serialize;
use std::path::PathBuf;
use windows::core::{Interface, GUID, HSTRING, PCWSTR};
use windows::Win32::Foundation::HWND;
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_ALL};
use windows::Win32::Foundation::PROPERTYKEY;
use windows::Win32::System::SystemServices::SFGAO_FOLDER;
use windows::Win32::UI::Shell::{
    BHID_EnumItems, BHID_SFUIObject, FileOperation, IContextMenu, IEnumShellItems, IFileOperation, IShellItem,
    IShellItem2, SHCreateItemFromParsingName, SHEmptyRecycleBinW, SHGetKnownFolderItem, SHQueryRecycleBinW,
    CMINVOKECOMMANDINFO, FOLDERID_RecycleBinFolder, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_SILENT,
    FOF_WANTNUKEWARNING, FOFX_RECYCLEONDELETE, KF_FLAG_DEFAULT, SHERB_NOCONFIRMATION,
    SHERB_NOPROGRESSUI, SHQUERYRBINFO, SIGDN_DESKTOPABSOLUTEPARSING, SIGDN_NORMALDISPLAY, FILEOPERATION_FLAGS,
};

const FMTID_DISPLACED: GUID = GUID::from_u128(0x9b174b33_40ff_11d2_a27e_00c04fc30871);
const PKEY_DELETED_FROM: PROPERTYKEY = PROPERTYKEY { fmtid: FMTID_DISPLACED, pid: 2 };
const PKEY_DATE_DELETED: PROPERTYKEY = PROPERTYKEY { fmtid: FMTID_DISPLACED, pid: 3 };
const PKEY_SIZE: PROPERTYKEY =
    PROPERTYKEY { fmtid: GUID::from_u128(0xb725f130_47ef_101a_a5f1_02608c9eebac), pid: 12 };

fn shell_err(e: windows::core::Error, what: &str) -> FsError {
    let code = e.code().0 as u32;
    if code == 0x8007_04C7 {
        return FsError::cancelled();
    }
    FsError::new(ErrorKind::Shell, format!("{what}: {}", e.message()))
}

fn item(path: &str) -> FsResult<IShellItem> {
    unsafe { SHCreateItemFromParsingName(&HSTRING::from(path), None) }
        .map_err(|e| shell_err(e, "Item not found").with_path(path))
}

/// Moves items to the Recycle Bin. Windows warns (natively) if an item is too large to be
/// recycled instead of silently deleting it (`FOF_WANTNUKEWARNING`).
pub fn recycle(paths: &[PathBuf], owner: Option<HWND>) -> FsResult<()> {
    for p in paths {
        aurel_fs::policy::check_destructive(p)?;
    }
    unsafe {
        let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL).map_err(|e| shell_err(e, "COM"))?;
        let flags = FOF_ALLOWUNDO.0 | FOF_NOCONFIRMATION.0 | FOF_SILENT.0 | FOF_WANTNUKEWARNING.0 | FOFX_RECYCLEONDELETE.0;
        op.SetOperationFlags(FILEOPERATION_FLAGS(flags)).map_err(|e| shell_err(e, "flags"))?;
        if let Some(h) = owner {
            let _ = op.SetOwnerWindow(h);
        }
        for p in paths {
            let it = item(&aurel_fs::path::display_string(p))?;
            op.DeleteItem(&it, None).map_err(|e| shell_err(e, "Delete"))?;
        }
        op.PerformOperations().map_err(|e| shell_err(e, "Delete"))?;
        if op.GetAnyOperationsAborted().map(|b| b.as_bool()).unwrap_or(false) {
            return Err(FsError::cancelled());
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecycledItem {
    /// Shell parsing name inside `$Recycle.Bin` — the id used for restore / delete.
    pub id: String,
    pub name: String,
    pub original_folder: String,
    pub deleted: i64,
    pub size: u64,
    pub is_dir: bool,
}

unsafe fn for_each_bin_item(mut f: impl FnMut(IShellItem)) -> FsResult<()> {
    let bin: IShellItem =
        SHGetKnownFolderItem(&FOLDERID_RecycleBinFolder, KF_FLAG_DEFAULT, None).map_err(|e| shell_err(e, "Recycle Bin"))?;
    let en: IEnumShellItems = bin.BindToHandler(None, &BHID_EnumItems).map_err(|e| shell_err(e, "Recycle Bin"))?;
    loop {
        let mut items: [Option<IShellItem>; 64] = std::array::from_fn(|_| None);
        let mut fetched = 0u32;
        let hr = en.Next(&mut items, Some(&mut fetched));
        if fetched == 0 || hr.is_err() {
            break;
        }
        for it in items.into_iter().take(fetched as usize).flatten() {
            f(it);
        }
    }
    Ok(())
}

pub fn list() -> FsResult<Vec<RecycledItem>> {
    let mut out = Vec::new();
    unsafe {
        for_each_bin_item(|it| {
            let id = it.GetDisplayName(SIGDN_DESKTOPABSOLUTEPARSING).map(take_pwstr).unwrap_or_default();
            // For recycled items the display name is the full original path.
            let display = it.GetDisplayName(SIGDN_NORMALDISPLAY).map(take_pwstr).unwrap_or_default();
            let name = std::path::Path::new(&display)
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
                .unwrap_or(display);
            let is_dir = it.GetAttributes(SFGAO_FOLDER).map(|a| a.0 & SFGAO_FOLDER.0 != 0).unwrap_or(false);
            let (mut original_folder, mut deleted, mut size) = (String::new(), 0i64, 0u64);
            if let Ok(i2) = it.cast::<IShellItem2>() {
                original_folder = i2.GetString(&PKEY_DELETED_FROM).map(take_pwstr).unwrap_or_default();
                if let Ok(ft) = i2.GetFileTime(&PKEY_DATE_DELETED) {
                    deleted = aurel_fs::entry::filetime_to_unix_ms(((ft.dwHighDateTime as u64) << 32) | ft.dwLowDateTime as u64);
                }
                size = i2.GetUInt64(&PKEY_SIZE).unwrap_or(0);
            }
            out.push(RecycledItem { id, name, original_folder, deleted, size, is_dir });
        })?;
    }
    out.sort_by(|a, b| b.deleted.cmp(&a.deleted));
    Ok(out)
}

/// Resolves ids to items *inside the Recycle Bin namespace* (needed for the `undelete` verb
/// and so that the `$I` metadata files are removed together with the data).
unsafe fn bin_items(ids: &[String]) -> FsResult<Vec<IShellItem>> {
    let wanted: std::collections::HashSet<String> = ids.iter().map(|s| s.to_lowercase()).collect();
    let mut found = Vec::new();
    for_each_bin_item(|it| {
        let id = it.GetDisplayName(SIGDN_DESKTOPABSOLUTEPARSING).map(take_pwstr).unwrap_or_default();
        if wanted.contains(&id.to_lowercase()) {
            found.push(it);
        }
    })?;
    if found.is_empty() && !ids.is_empty() {
        return Err(FsError::new(ErrorKind::NotFound, "The item is no longer in the Recycle Bin."));
    }
    Ok(found)
}

/// Restores items to their original location (shell "undelete" verb, exactly like Explorer).
pub fn restore(ids: &[String], owner: Option<HWND>) -> FsResult<()> {
    use windows::Win32::UI::Shell::{ILFree, IShellItemArray, SHCreateShellItemArrayFromIDLists, SHGetIDListFromObject};
    unsafe {
        let items = bin_items(ids)?;
        let mut pidls = Vec::new();
        for it in &items {
            pidls.push(SHGetIDListFromObject(it).map_err(|e| shell_err(e, "Restore"))?);
        }
        let raw: Vec<*const _> = pidls.iter().map(|p| *p as *const _).collect();
        let arr: windows::core::Result<IShellItemArray> = SHCreateShellItemArrayFromIDLists(&raw);
        let result = (|| -> FsResult<()> {
            let arr = arr.map_err(|e| shell_err(e, "Restore"))?;
            let cm: IContextMenu = arr.BindToHandler(None, &BHID_SFUIObject).map_err(|e| shell_err(e, "Restore"))?;
            let hmenu = windows::Win32::UI::WindowsAndMessaging::CreatePopupMenu().map_err(|e| shell_err(e, "menu"))?;
            let _ = cm.QueryContextMenu(hmenu, 0, 1, 0x7FFF, 0);
            let verb = b"undelete\0";
            let info = CMINVOKECOMMANDINFO {
                cbSize: std::mem::size_of::<CMINVOKECOMMANDINFO>() as u32,
                fMask: 0x0000_0400, // CMIC_MASK_FLAG_NO_UI
                hwnd: owner.unwrap_or_default(),
                lpVerb: windows::core::PCSTR(verb.as_ptr()),
                nShow: 1,
                ..Default::default()
            };
            let r = cm.InvokeCommand(&info);
            let _ = windows::Win32::UI::WindowsAndMessaging::DestroyMenu(hmenu);
            r.map_err(|e| shell_err(e, "Restore"))
        })();
        for p in pidls {
            ILFree(Some(p));
        }
        result
    }
}

/// Permanently removes items from the Recycle Bin.
pub fn purge(ids: &[String], owner: Option<HWND>) -> FsResult<()> {
    unsafe {
        let items = bin_items(ids)?;
        let op: IFileOperation = CoCreateInstance(&FileOperation, None, CLSCTX_ALL).map_err(|e| shell_err(e, "COM"))?;
        op.SetOperationFlags(FILEOPERATION_FLAGS(FOF_NOCONFIRMATION.0 | FOF_SILENT.0))
            .map_err(|e| shell_err(e, "flags"))?;
        if let Some(h) = owner {
            let _ = op.SetOwnerWindow(h);
        }
        for it in &items {
            op.DeleteItem(it, None).map_err(|e| shell_err(e, "Delete"))?;
        }
        op.PerformOperations().map_err(|e| shell_err(e, "Delete"))
    }
}

pub fn empty(owner: Option<HWND>) -> FsResult<()> {
    unsafe {
        SHEmptyRecycleBinW(owner, PCWSTR::null(), SHERB_NOCONFIRMATION | SHERB_NOPROGRESSUI)
            .or_else(|e| if e.code().0 as u32 == 0x8000_FFFF { Ok(()) } else { Err(e) }) // E_UNEXPECTED = already empty
            .map_err(|e| shell_err(e, "Empty Recycle Bin"))
    }
}

#[derive(Debug, Clone, Copy, Serialize)]
pub struct BinInfo {
    pub items: i64,
    pub bytes: i64,
}

pub fn info() -> BinInfo {
    let mut q = SHQUERYRBINFO { cbSize: std::mem::size_of::<SHQUERYRBINFO>() as u32, ..Default::default() };
    let _ = unsafe { SHQueryRecycleBinW(PCWSTR::null(), &mut q) };
    let _ = wide; // keep helper import used on all cfgs
    BinInfo { items: q.i64NumItems, bytes: q.i64Size }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_item(i: &RecycledItem, name: &str, folder: &std::path::Path) -> bool {
        !i.id.is_empty() && !i.is_dir && i.size == 3 && i.name == name
            && i.original_folder.eq_ignore_ascii_case(&folder.to_string_lossy())
    }

    #[test]
    fn cleanup_only_matches_the_current_fixture() {
        let folder = std::path::Path::new(r"C:\Temp\fixture");
        let name = "aurel-test-42.txt";
        let mut item = RecycledItem {
            id: "fixture".into(), name: name.into(), original_folder: r"C:\Other".into(),
            deleted: 0, size: 3, is_dir: false,
        };
        assert!(!test_item(&item, name, folder));
        item.original_folder = folder.display().to_string();
        assert!(test_item(&item, name, folder));
        item.name = "aurel-test-43.txt".into();
        assert!(!test_item(&item, name, folder));
    }

    #[test]
    #[ignore = "needs an interactive Windows desktop (shell, Recycle Bin, DWM); run locally with --include-ignored"]
    fn recycle_and_restore_roundtrip() {
        crate::com::init_sta();
        let t = tempfile::tempdir().unwrap();
        let unique = format!("aurel-test-{}.txt", std::process::id());
        let f = t.path().join(&unique);
        std::fs::write(&f, b"bin").unwrap();
        recycle(&[f.clone()], None).unwrap();
        assert!(!f.exists());
        let items = list().unwrap();
        let mine = items.iter().find(|i| test_item(i, &unique, t.path()));
        let mine = mine.expect("recycled item is listed");
        assert_eq!(mine.size, 3);
        assert!(mine.original_folder.to_lowercase().contains(&t.path().file_name().unwrap().to_string_lossy().to_lowercase()));
        restore(&[mine.id.clone()], None).unwrap();
        assert!(f.exists(), "restored to original location");
        // clean up: recycle again and purge
        recycle(&[f.clone()], None).unwrap();
        // Only this run's file in its own temporary directory.
        let ids: Vec<String> = list()
            .unwrap()
            .into_iter()
            .filter(|i| test_item(i, &unique, t.path()))
            .map(|i| i.id)
            .collect();
        assert_eq!(ids.len(), 1);
        purge(&ids, None).unwrap();
        assert!(!list().unwrap().iter().any(|i| ids.contains(&i.id)));
    }
}
