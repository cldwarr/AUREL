//! Dragging files out of AUREL into other applications (Explorer, the desktop, mail, chat,
//! browsers …) with a real Shell data object — the same one Explorer uses, so targets see
//! ordinary files (CF_HDROP, shell IDLists, file contents for virtual targets).
//!
//! Must run on the window's UI thread (OLE is initialized there). `SHDoDragDrop` runs a modal
//! loop until the user drops or cancels; AUREL's own window is a drop target too, so drops
//! back into AUREL arrive as ordinary file drops.

use crate::menu::{err, Pidl};
use aurel_fs::{ErrorKind, FsError, FsResult};
use std::path::PathBuf;
use windows::core::HSTRING;
use windows::Win32::Foundation::{HWND, POINT};
use windows::Win32::System::Com::{CoCreateInstance, IDataObject, CLSCTX_INPROC_SERVER};
use windows::Win32::System::Ole::{DROPEFFECT, DROPEFFECT_COPY, DROPEFFECT_LINK, DROPEFFECT_MOVE};
use windows::Win32::UI::Shell::Common::ITEMIDLIST;
use windows::Win32::UI::Shell::{
    BHID_DataObject, CLSID_DragDropHelper, IDragSourceHelper, IShellItem, IShellItemArray, SHCreateItemFromParsingName,
    SHCreateShellItemArrayFromIDLists, SHDoDragDrop, SHGetIDListFromObject,
};
use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

/// What the drop target did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum DragOutcome {
    None,
    Copy,
    Move,
    Link,
}

/// The Shell data object for `paths` (what Explorer puts on drags and the clipboard).
pub fn data_object(paths: &[PathBuf]) -> FsResult<IDataObject> {
    unsafe {
        let mut pidls = Vec::with_capacity(paths.len());
        for p in paths {
            let item: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(aurel_fs::path::display_string(p).as_str()), None)
                .map_err(|e| err(e).with_path(p))?;
            pidls.push(Pidl(SHGetIDListFromObject(&item).map_err(err)?));
        }
        let raw: Vec<*const ITEMIDLIST> = pidls.iter().map(|p| p.0 as *const _).collect();
        let arr: IShellItemArray = SHCreateShellItemArrayFromIDLists(&raw).map_err(err)?;
        arr.BindToHandler(None, &BHID_DataObject).map_err(err)
    }
}

// AUREL windows share the UI thread. Only expose names already known here:
// asking an external archive for CF_HDROP during DragEnter can extract it early.
thread_local! {
    static LOCAL_DRAG: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) };
}

pub(crate) fn local_drag() -> Vec<String> {
    LOCAL_DRAG.with_borrow(Clone::clone)
}

/// Starts a drag of `paths`. Blocks (pumping messages) until the drop or cancel.
pub fn drag_out(hwnd: HWND, paths: &[PathBuf]) -> FsResult<DragOutcome> {
    if paths.is_empty() {
        return Ok(DragOutcome::None);
    }
    unsafe {
        let data = data_object(paths)?;

        // Drag image: with no window, the shell renders the items' icons with a count badge.
        if let Ok(helper) = CoCreateInstance::<_, IDragSourceHelper>(&CLSID_DragDropHelper, None, CLSCTX_INPROC_SERVER) {
            let mut pt = POINT::default();
            let _ = GetCursorPos(&mut pt);
            let _ = helper.InitializeFromWindow(None, Some(&pt), &data);
        }

        let allowed = if paths.iter().any(|p| aurel_archive::split_browsable(p).is_some_and(|(_, inner)| !inner.is_empty())) {
            DROPEFFECT_COPY
        } else {
            DROPEFFECT_COPY | DROPEFFECT_MOVE | DROPEFFECT_LINK
        };
        let names = paths.iter().map(|p| aurel_fs::path::display_string(p)).collect();
        let previous = LOCAL_DRAG.replace(names);
        let result = SHDoDragDrop(Some(hwnd), &data, None, allowed);
        LOCAL_DRAG.replace(previous);
        let effect: DROPEFFECT = result.map_err(|e| FsError::new(ErrorKind::Shell, e.message()))?;
        Ok(if effect.0 & DROPEFFECT_MOVE.0 != 0 {
            DragOutcome::Move
        } else if effect.0 & DROPEFFECT_COPY.0 != 0 {
            DragOutcome::Copy
        } else if effect.0 & DROPEFFECT_LINK.0 != 0 {
            DragOutcome::Link
        } else {
            DragOutcome::None
        })
    }
}

/// Modifier keys held right now (used to decide copy vs move for drops into AUREL).
#[derive(Debug, Clone, Copy, serde::Serialize)]
pub struct KeyState {
    pub ctrl: bool,
    pub shift: bool,
    pub alt: bool,
}

pub fn key_state() -> KeyState {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_MENU, VK_SHIFT};
    let down = |vk: u16| unsafe { (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0 };
    KeyState { ctrl: down(VK_CONTROL.0), shift: down(VK_SHIFT.0), alt: down(VK_MENU.0) }
}
