//! Native preview handlers (`IPreviewHandler`), the same components Explorer's preview pane uses:
//! Word / Excel / PowerPoint (with Office), Outlook mail, RTF, fonts, PDF (Edge), 3MF and any
//! third-party handler. A plain child window is placed over the web view at the rectangle the UI
//! reserves for it; the handler draws into that window (out of process for most handlers, via
//! `prevhost.exe`).
//!
//! Everything except [`handler_for`] must run on the thread that owns the window (Tauri's main
//! thread, an STA with a message loop).

use crate::com::wide;
use aurel_fs::{ErrorKind, FsError, FsResult};
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use windows::core::{Interface, GUID, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{CreateSolidBrush, DeleteObject, HBRUSH, HGDIOBJ};
use windows::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER, STGM_READ, STGM_SHARE_DENY_NONE};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::PropertiesSystem::{IInitializeWithFile, IInitializeWithStream};
use windows::Win32::UI::Shell::{
    AssocQueryStringW, IInitializeWithItem, IPreviewHandler, IPreviewHandlerVisuals, IShellItem, SHCreateItemFromParsingName, SHCreateStreamOnFileEx, ASSOCF_INIT_DEFAULTTOSTAR,
    ASSOCF_NOTRUNCATE, ASSOCSTR_SHELLEXTENSION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, RegisterClassExW, SetClassLongPtrW, SetWindowPos, ShowWindow, GCLP_HBRBACKGROUND, HWND_TOP, SWP_NOACTIVATE, SWP_SHOWWINDOW, SW_HIDE, WINDOW_EX_STYLE,
    WNDCLASSEXW, WS_CHILD, WS_CLIPCHILDREN, WS_CLIPSIBLINGS,
};

const IID_PREVIEW_HANDLER: &str = "{8895b1c6-b41f-4c1c-a562-0d564250836f}";

/// CLSID of the preview handler registered for the file's extension, if any.
pub fn handler_for(path: &Path) -> Option<GUID> {
    let ext = path.extension()?.to_str()?;
    let assoc = HSTRING::from(format!(".{ext}"));
    let iid = HSTRING::from(IID_PREVIEW_HANDLER);
    let mut buf = [0u16; 64];
    let mut len = buf.len() as u32;
    unsafe {
        AssocQueryStringW(ASSOCF_INIT_DEFAULTTOSTAR | ASSOCF_NOTRUNCATE, ASSOCSTR_SHELLEXTENSION, &assoc, &iid, Some(PWSTR(buf.as_mut_ptr())), &mut len).ok().ok()?;
    }
    let s = String::from_utf16_lossy(&buf[..len.saturating_sub(1) as usize]);
    GUID::try_from(s.trim_matches(['{', '}'])).ok()
}

/// Display name of a handler (from `HKCR\CLSID\{…}`), for tooltips.
pub fn handler_name(clsid: &GUID) -> String {
    use windows::Win32::System::Registry::{RegGetValueW, HKEY_CLASSES_ROOT, RRF_RT_REG_SZ};
    let key = HSTRING::from(format!("CLSID\\{{{clsid:?}}}"));
    let mut buf = [0u16; 260];
    let mut size = (buf.len() * 2) as u32;
    unsafe {
        if RegGetValueW(HKEY_CLASSES_ROOT, &key, PCWSTR::null(), RRF_RT_REG_SZ, None, Some(buf.as_mut_ptr() as *mut _), Some(&mut size)).is_ok() {
            return String::from_utf16_lossy(&buf[..(size as usize / 2).saturating_sub(1)]);
        }
    }
    String::new()
}

struct Host {
    window: HWND,
    handler: Option<(PathBuf, IPreviewHandler)>,
    brush: HBRUSH,
}

thread_local! {
    static HOSTS: RefCell<HashMap<isize, Host>> = RefCell::new(HashMap::new());
}

unsafe extern "system" fn host_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    DefWindowProcW(hwnd, msg, wp, lp)
}

fn class_name() -> PCWSTR {
    static NAME: std::sync::OnceLock<Vec<u16>> = std::sync::OnceLock::new();
    let name = NAME.get_or_init(|| {
        let n = wide("AurelPreviewHost");
        unsafe {
            let wc = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                lpfnWndProc: Some(host_proc),
                hInstance: GetModuleHandleW(None).unwrap_or_default().into(),
                lpszClassName: PCWSTR(n.as_ptr()),
                ..Default::default()
            };
            RegisterClassExW(&wc);
        }
        n
    });
    PCWSTR(name.as_ptr())
}

fn rgb(c: u32) -> COLORREF {
    // 0xRRGGBB → COLORREF (0x00BBGGRR)
    COLORREF(((c & 0xFF) << 16) | (c & 0xFF00) | ((c >> 16) & 0xFF))
}

fn err(e: windows::core::Error, path: &Path) -> FsError {
    FsError::new(ErrorKind::Unsupported, format!("The preview handler failed: {}", e.message())).with_path(path)
}

unsafe fn create_handler(path: &Path, clsid: &GUID) -> windows::core::Result<IPreviewHandler> {
    // most handlers are registered to run out of process (prevhost.exe): a crash there cannot
    // take AUREL down. In-process is the fallback for handlers that only support that.
    let handler: IPreviewHandler = match CoCreateInstance(clsid, None, CLSCTX_LOCAL_SERVER) {
        Ok(h) => h,
        Err(_) => CoCreateInstance(clsid, None, CLSCTX_INPROC_SERVER)?,
    };
    let file = HSTRING::from(path.as_os_str());
    if let Ok(init) = handler.cast::<IInitializeWithFile>() {
        if init.Initialize(&file, STGM_READ.0).is_ok() {
            return Ok(handler);
        }
    }
    if let Ok(init) = handler.cast::<IInitializeWithItem>() {
        let item: IShellItem = SHCreateItemFromParsingName(&file, None)?;
        if init.Initialize(&item, STGM_READ.0).is_ok() {
            return Ok(handler);
        }
    }
    let init = handler.cast::<IInitializeWithStream>()?;
    let stream = SHCreateStreamOnFileEx(&file, (STGM_READ | STGM_SHARE_DENY_NONE).0, 0, false, None)?;
    init.Initialize(&stream, STGM_READ.0)?;
    Ok(handler)
}

/// Shows `path` at `rect` (physical pixels, client coordinates of `parent`). Re-uses the
/// handler when the file is the same; otherwise unloads the previous one first.
pub fn show(parent: HWND, path: &Path, rect: RECT, background: u32, text: u32) -> FsResult<()> {
    let clsid = handler_for(path).ok_or_else(|| FsError::new(ErrorKind::Unsupported, "No preview handler is registered for this file type.").with_path(path))?;
    HOSTS.with(|hosts| unsafe {
        let mut hosts = hosts.borrow_mut();
        let key = parent.0 as isize;
        if !hosts.contains_key(&key) {
            let window = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                class_name(),
                PCWSTR::null(),
                WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS,
                rect.left,
                rect.top,
                rect.right - rect.left,
                rect.bottom - rect.top,
                Some(parent),
                None,
                Some(GetModuleHandleW(None).unwrap_or_default().into()),
                None,
            )
            .map_err(|e| err(e, path))?;
            hosts.insert(key, Host { window, handler: None, brush: HBRUSH::default() });
        }
        let host = hosts.get_mut(&key).expect("host");
        // background of the host itself, so resizing never flashes white in dark mode
        let brush = CreateSolidBrush(rgb(background));
        SetClassLongPtrW(host.window, GCLP_HBRBACKGROUND, brush.0 as isize);
        if !host.brush.is_invalid() {
            let _ = DeleteObject(HGDIOBJ(host.brush.0));
        }
        host.brush = brush;
        let _ = SetWindowPos(host.window, Some(HWND_TOP), rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top, SWP_SHOWWINDOW | SWP_NOACTIVATE);
        let client = RECT { left: 0, top: 0, right: rect.right - rect.left, bottom: rect.bottom - rect.top };
        if let Some((p, h)) = &host.handler {
            if p == path {
                let _ = h.SetRect(&client);
                return Ok(());
            }
            let _ = h.Unload();
            host.handler = None;
        }
        let handler = create_handler(path, &clsid).map_err(|e| err(e, path))?;
        if let Ok(v) = handler.cast::<IPreviewHandlerVisuals>() {
            let _ = v.SetBackgroundColor(rgb(background));
            let _ = v.SetTextColor(rgb(text));
        }
        handler.SetWindow(host.window, &client).map_err(|e| err(e, path))?;
        if let Err(e) = handler.DoPreview() {
            let _ = handler.Unload();
            return Err(err(e, path));
        }
        host.handler = Some((path.to_path_buf(), handler));
        Ok(())
    })
}

/// Moves / resizes the preview (after layout changes).
pub fn place(parent: HWND, rect: RECT) {
    HOSTS.with(|hosts| unsafe {
        if let Some(host) = hosts.borrow().get(&(parent.0 as isize)) {
            let _ = SetWindowPos(host.window, Some(HWND_TOP), rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top, SWP_NOACTIVATE);
            if let Some((_, h)) = &host.handler {
                let _ = h.SetRect(&RECT { left: 0, top: 0, right: rect.right - rect.left, bottom: rect.bottom - rect.top });
            }
        }
    });
}

/// Hides the preview and unloads the handler (releasing the file, so it can be renamed or deleted).
pub fn hide(parent: HWND) {
    HOSTS.with(|hosts| unsafe {
        if let Some(host) = hosts.borrow_mut().get_mut(&(parent.0 as isize)) {
            let _ = ShowWindow(host.window, SW_HIDE);
            if let Some((_, h)) = host.handler.take() {
                let _ = h.Unload();
            }
        }
    });
}

/// Releases everything for a window that is closing.
pub fn destroy(parent: HWND) {
    HOSTS.with(|hosts| unsafe {
        if let Some(mut host) = hosts.borrow_mut().remove(&(parent.0 as isize)) {
            if let Some((_, h)) = host.handler.take() {
                let _ = h.Unload();
            }
            let _ = DestroyWindow(host.window);
            if !host.brush.is_invalid() {
                let _ = DeleteObject(HGDIOBJ(host.brush.0));
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "reads the machine's file associations; run locally with --include-ignored"]
    fn finds_registered_handlers() {
        for ext in ["rtf", "ttf", "pdf", "eml", "docx", "txt", "zzz"] {
            let p = PathBuf::from(format!("C:\\x.{ext}"));
            let h = handler_for(&p);
            eprintln!("{ext}: {:?} {}", h, h.map(|g| handler_name(&g)).unwrap_or_default());
        }
        assert!(handler_for(Path::new("C:\\x.ttf")).is_some(), "Windows ships a font previewer");
        assert!(handler_for(Path::new("C:\\x.zzz")).is_none());
    }
}
