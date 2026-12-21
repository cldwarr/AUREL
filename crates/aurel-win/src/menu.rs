//! Native Windows Shell context menus (the full Explorer menu, with every installed
//! extension: 7-Zip, Git, antivirus, "Send to", "Open with", "Give access to" …).
//!
//! Must be called on the thread that owns the window (Tauri's main thread). The window is
//! subclassed once (`install`) so owner-drawn and dynamic submenus (`IContextMenu2/3`) work.

use crate::com::wide;
use aurel_fs::{ErrorKind, FsError, FsResult};
use std::cell::RefCell;
use std::path::PathBuf;
use windows::core::{Interface, HSTRING, PCSTR, PCWSTR, PSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, WPARAM};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    BHID_SFObject, BHID_SFUIObject, DefSubclassProc, IContextMenu, IContextMenu2, IContextMenu3, IShellFolder, IShellItem,
    IShellItemArray, ILFree, SHCreateItemFromParsingName, SHCreateShellItemArrayFromIDLists, SHGetIDListFromObject,
    SetWindowSubclass, CMINVOKECOMMANDINFOEX,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreatePopupMenu, DestroyMenu, GetCursorPos, InsertMenuW, TrackPopupMenuEx, MF_BYPOSITION, MF_SEPARATOR, MF_STRING,
    TPM_RETURNCMD, TPM_RIGHTBUTTON, WM_DRAWITEM, WM_INITMENUPOPUP, WM_MEASUREITEM, WM_MENUCHAR,
};

thread_local! {
    static ACTIVE: RefCell<Option<IContextMenu>> = const { RefCell::new(None) };
}

const FIRST_SHELL_ID: u32 = 1;
const LAST_SHELL_ID: u32 = 0x6FFF;
const FIRST_EXTRA_ID: u32 = 0x7000;

unsafe extern "system" fn subclass_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM, _id: usize, _data: usize) -> LRESULT {
    if matches!(msg, WM_INITMENUPOPUP | WM_DRAWITEM | WM_MEASUREITEM | WM_MENUCHAR) {
        let active = ACTIVE.with(|a| a.borrow().clone());
        if let Some(cm) = active {
            if let Ok(cm3) = cm.cast::<IContextMenu3>() {
                let mut res = LRESULT(0);
                if cm3.HandleMenuMsg2(msg, wp, lp, Some(&mut res)).is_ok() {
                    return res;
                }
            } else if let Ok(cm2) = cm.cast::<IContextMenu2>() {
                if cm2.HandleMenuMsg(msg, wp, lp).is_ok() {
                    return LRESULT(0);
                }
            }
        }
    }
    DefSubclassProc(hwnd, msg, wp, lp)
}

/// Installs the message forwarding needed by shell submenus. Call once per window.
pub fn install(hwnd: HWND) {
    unsafe {
        let _ = SetWindowSubclass(hwnd, Some(subclass_proc), 0xA0E1, 0);
    }
}

#[derive(Debug, Clone, serde::Deserialize)]
pub struct ExtraItem {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, serde::Serialize, PartialEq, Eq)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum MenuOutcome {
    /// Dismissed.
    None,
    /// The shell executed the command itself.
    Invoked,
    /// A verb AUREL handles itself (rename, delete, copy, cut, paste) for a consistent UX.
    Internal(String),
    /// One of the extra AUREL items.
    Extra(String),
}

const INTERNAL_VERBS: [&str; 6] = ["rename", "delete", "cut", "copy", "paste", "newfolder"];

pub(crate) struct Pidl(pub(crate) *mut ITEMIDLIST);
impl Drop for Pidl {
    fn drop(&mut self) {
        unsafe { ILFree(Some(self.0)) }
    }
}

pub(crate) fn err(e: windows::core::Error) -> FsError {
    FsError::new(ErrorKind::Shell, e.message())
}

unsafe fn items_menu(hwnd: HWND, paths: &[PathBuf]) -> FsResult<IContextMenu> {
    let mut pidls = Vec::with_capacity(paths.len());
    for p in paths {
        let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(aurel_fs::path::display_string(p).as_str()), None)
            .map_err(|e| err(e).with_path(p))?;
        pidls.push(Pidl(SHGetIDListFromObject(&item).map_err(err)?));
    }
    let raw: Vec<*const ITEMIDLIST> = pidls.iter().map(|p| p.0 as *const _).collect();
    let arr: IShellItemArray = SHCreateShellItemArrayFromIDLists(&raw).map_err(err)?;
    let _ = hwnd;
    arr.BindToHandler(None, &BHID_SFUIObject).map_err(err)
}

unsafe fn background_menu(hwnd: HWND, folder: &PathBuf) -> FsResult<IContextMenu> {
    let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(aurel_fs::path::display_string(folder).as_str()), None)
        .map_err(|e| err(e).with_path(folder))?;
    let sf: IShellFolder = item.BindToHandler(None, &BHID_SFObject).map_err(err)?;
    sf.CreateViewObject(hwnd).map_err(err)
}

fn verb_of(cm: &IContextMenu, offset: u32) -> Option<String> {
    let mut buf = [0u16; 128];
    unsafe {
        cm.GetCommandString(offset as usize, 0x4 /* GCS_VERBW */, None, PSTR(buf.as_mut_ptr() as *mut u8), buf.len() as u32)
            .ok()?;
    }
    let len = buf.iter().position(|&c| c == 0).unwrap_or(0);
    Some(String::from_utf16_lossy(&buf[..len]).to_lowercase())
}

/// Shows the native context menu for `paths` (or the folder background when `paths` is empty).
/// `point` is in physical pixels relative to the window's client area; `None` = at the cursor.
pub fn show(
    hwnd: HWND,
    folder: &PathBuf,
    paths: &[PathBuf],
    extended: bool,
    point: Option<(i32, i32)>,
    extras: &[ExtraItem],
) -> FsResult<MenuOutcome> {
    unsafe {
        let cm = if paths.is_empty() { background_menu(hwnd, folder)? } else { items_menu(hwnd, paths)? };
        let hmenu = CreatePopupMenu().map_err(err)?;
        // CMF_NORMAL | CMF_EXPLORE | CMF_CANRENAME (| CMF_EXTENDEDVERBS with Shift)
        let mut flags = 0x4 | 0x10;
        if extended {
            flags |= 0x100;
        }
        let hr = cm.QueryContextMenu(hmenu, 0, FIRST_SHELL_ID, LAST_SHELL_ID, flags);
        if hr.is_err() {
            let _ = DestroyMenu(hmenu);
            return Err(err(hr.into()));
        }
        if !extras.is_empty() {
            let _ = InsertMenuW(hmenu, 0, MF_BYPOSITION | MF_SEPARATOR, 0, PCWSTR::null());
            for (i, x) in extras.iter().enumerate().rev() {
                let w = wide(&x.label);
                let _ = InsertMenuW(hmenu, 0, MF_BYPOSITION | MF_STRING, (FIRST_EXTRA_ID + i as u32) as usize, PCWSTR(w.as_ptr()));
            }
        }

        let mut pt = POINT::default();
        match point {
            Some((x, y)) => {
                pt = POINT { x, y };
                let _ = windows::Win32::Graphics::Gdi::ClientToScreen(hwnd, &mut pt);
            }
            None => {
                let _ = GetCursorPos(&mut pt);
            }
        }

        ACTIVE.with(|a| *a.borrow_mut() = Some(cm.clone()));
        let cmd = TrackPopupMenuEx(hmenu, (TPM_RETURNCMD | TPM_RIGHTBUTTON).0, pt.x, pt.y, hwnd, None).0 as u32;
        ACTIVE.with(|a| *a.borrow_mut() = None);

        let outcome = if cmd == 0 {
            Ok(MenuOutcome::None)
        } else if cmd >= FIRST_EXTRA_ID {
            Ok(MenuOutcome::Extra(extras[(cmd - FIRST_EXTRA_ID) as usize].id.clone()))
        } else {
            let offset = cmd - FIRST_SHELL_ID;
            match verb_of(&cm, offset) {
                Some(v) if INTERNAL_VERBS.contains(&v.as_str()) => Ok(MenuOutcome::Internal(v)),
                _ => {
                    let dir = HSTRING::from(aurel_fs::path::display_string(folder).as_str());
                    let mut info = CMINVOKECOMMANDINFOEX {
                        cbSize: std::mem::size_of::<CMINVOKECOMMANDINFOEX>() as u32,
                        fMask: 0x4000 | 0x2000_0000, // CMIC_MASK_UNICODE | CMIC_MASK_PTINVOKE
                        hwnd,
                        lpVerb: PCSTR(offset as usize as *const u8),
                        lpVerbW: PCWSTR(offset as usize as *const u16),
                        lpDirectoryW: PCWSTR(dir.as_ptr()),
                        nShow: 1,
                        ptInvoke: pt,
                        ..Default::default()
                    };
                    if extended {
                        info.fMask |= 0x1000_0000; // CMIC_MASK_SHIFT_DOWN
                    }
                    cm.InvokeCommand(&info as *const _ as *const _).map(|_| MenuOutcome::Invoked).map_err(err)
                }
            }
        };
        let _ = DestroyMenu(hmenu);
        outcome
    }
}
