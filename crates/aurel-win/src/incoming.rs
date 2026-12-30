//! Accept delayed-rendered archive files while the source still owns its OLE data.
//! Wry normally reduces IDataObject to paths (and may request them on DragEnter).
use aurel_fs::path::is_within;
use std::{cell::Cell, rc::Rc, sync::Arc};
use windows::core::{implement, Ref, Result, BOOL, HSTRING};
use windows::Win32::{
    Foundation::{CloseHandle, HANDLE, HWND, LPARAM, POINT, POINTL},
    Graphics::Gdi::ScreenToClient,
    System::{
        Com::{IDataObject, DVASPECT_CONTENT, FORMATETC, TYMED_HGLOBAL},
        DataExchange::RegisterClipboardFormatW,
        Ole::{
            IDropTarget, IDropTarget_Impl, RegisterDragDrop, RevokeDragDrop, CF_HDROP, DROPEFFECT,
            DROPEFFECT_COPY, DROPEFFECT_MOVE, DROPEFFECT_NONE,
        },
        SystemServices::{MK_CONTROL, MODIFIERKEYS_FLAGS},
        Threading::{CreateEventW, SetEvent},
    },
    UI::{Shell::*, WindowsAndMessaging::EnumChildWindows},
};

#[derive(Clone, serde::Serialize)]
pub struct Drag {
    pub kind: &'static str,
    pub x: i32,
    pub y: i32,
    pub paths: Vec<String>,
}

// The webview resolves the exact release point. Pump STA messages so WebView2
// can process the request even when the drag started in another process.
pub struct Reply {
    event: isize,
    path: parking_lot::Mutex<Option<String>>,
}
impl Reply {
    fn handle(&self) -> HANDLE {
        HANDLE(self.event as _)
    }
    pub fn send(&self, path: Option<String>) {
        *self.path.lock() = path;
        unsafe {
            let _ = SetEvent(self.handle());
        }
    }
}
impl Drop for Reply {
    fn drop(&mut self) {
        unsafe {
            let _ = CloseHandle(self.handle());
        }
    }
}

pub fn resolve(timeout: u32, request: impl FnOnce(Arc<Reply>)) -> Option<String> {
    let event = unsafe { CreateEventW(None, true, false, None) }.ok()?;
    let reply = Arc::new(Reply {
        event: event.0 as _,
        path: Default::default(),
    });
    request(reply.clone());
    use windows::Win32::UI::WindowsAndMessaging::*;
    let started = std::time::Instant::now();
    loop {
        let remaining = timeout.saturating_sub(started.elapsed().as_millis() as u32);
        if remaining == 0 {
            return None;
        }
        unsafe {
            match MsgWaitForMultipleObjectsEx(
                Some(&[event]),
                remaining,
                QS_ALLINPUT,
                MWMO_INPUTAVAILABLE,
            )
            .0
            {
                0 => break,
                1 => {
                    let mut msg = MSG::default();
                    if PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                        if msg.message == WM_QUIT {
                            PostQuitMessage(msg.wParam.0 as i32);
                            return None;
                        }
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
                _ => return None,
            }
        }
    }
    let path = reply.path.lock().take();
    path
}

fn format_etc(format: u16) -> FORMATETC {
    FORMATETC {
        cfFormat: format,
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as _,
        ..Default::default()
    }
}

fn offers(data: &IDataObject, format: u16) -> bool {
    format != 0 && unsafe { data.QueryGetData(&format_etc(format)) }.is_ok()
}

// Request delayed rendering only after release. Keep the medium alive through
// the copy: some sources tie temporary files to pUnkForRelease.
struct Medium(windows::Win32::System::Com::STGMEDIUM);
impl Drop for Medium {
    fn drop(&mut self) {
        unsafe {
            windows::Win32::System::Ole::ReleaseStgMedium(&mut self.0);
        }
    }
}

fn paths(data: &IDataObject) -> Option<(Medium, Vec<String>)> {
    unsafe {
        let medium = Medium(data.GetData(&format_etc(CF_HDROP.0)).ok()?);
        if medium.0.tymed != TYMED_HGLOBAL.0 as u32 {
            return None;
        }
        let drop = HDROP(medium.0.u.hGlobal.0);
        let count = DragQueryFileW(drop, u32::MAX, None);
        if count == 0 {
            return None;
        }
        let mut files = Vec::new();
        for index in 0..count {
            let len = DragQueryFileW(drop, index, None);
            if len == 0 {
                return None;
            }
            let mut buf = vec![0; len as usize + 1];
            if DragQueryFileW(drop, index, Some(&mut buf)) != len {
                return None;
            }
            files.push(String::from_utf16(&buf[..len as usize]).ok()?);
        }
        Some((medium, files))
    }
}
fn shell_copy(data: &IDataObject, dest: &str, pt: &POINTL) -> Result<DROPEFFECT> {
    unsafe {
        let folder: IShellItem = SHCreateItemFromParsingName(&HSTRING::from(dest), None)?;
        let target: IDropTarget = folder.BindToHandler(None, &BHID_SFUIObject)?;
        let mut effect = DROPEFFECT_COPY;
        target.DragEnter(data, MK_CONTROL, *pt, &mut effect)?;
        if effect.0 & DROPEFFECT_COPY.0 == 0 {
            target.DragLeave()?;
            return Err(windows::core::Error::from_hresult(
                windows::Win32::Foundation::DV_E_FORMATETC,
            ));
        }
        effect = DROPEFFECT_COPY;
        target.Drop(data, MK_CONTROL, *pt, &mut effect)?;
        Ok(effect)
    }
}

type Handler = Rc<dyn Fn(Drag) -> Option<String>>;
#[implement(IDropTarget)]
struct Target {
    root: HWND,
    handler: Handler,
    active: Cell<bool>,
    copy_only: Cell<bool>,
}

impl Target {
    fn emit(&self, kind: &'static str, pt: &POINTL, paths: Vec<String>) -> Option<String> {
        let mut p = POINT { x: pt.x, y: pt.y };
        unsafe {
            let _ = ScreenToClient(self.root, &mut p);
        }
        (self.handler)(Drag {
            kind,
            x: p.x,
            y: p.y,
            paths,
        })
    }
}

#[allow(non_snake_case)]
impl IDropTarget_Impl for Target_Impl {
    fn DragEnter(
        &self,
        obj: Ref<'_, IDataObject>,
        _: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> Result<()> {
        self.active.set(false);
        let allowed = unsafe { effect.read() };
        unsafe {
            *effect = DROPEFFECT_NONE;
        }
        let Some(data) = obj.as_ref() else {
            return Ok(());
        };
        let has = |name| offers(data, unsafe { RegisterClipboardFormatW(name) } as u16);
        let files = offers(data, CF_HDROP.0);
        let virtual_files = has(CFSTR_FILEDESCRIPTORW) || has(CFSTR_FILEDESCRIPTORA);
        if !files && !virtual_files && !has(CFSTR_SHELLIDLIST) {
            return Ok(());
        }
        self.copy_only
            .set(allowed.0 & DROPEFFECT_MOVE.0 == 0);
        self.active.set(true);
        self.emit("enter", pt, vec![]);
        unsafe {
            *effect = DROPEFFECT_COPY;
        }
        Ok(())
    }

    fn DragOver(&self, _: MODIFIERKEYS_FLAGS, pt: &POINTL, effect: *mut DROPEFFECT) -> Result<()> {
        if self.active.get() {
            self.emit("over", pt, vec![]);
        }
        unsafe {
            *effect = if self.active.get() {
                DROPEFFECT_COPY
            } else {
                DROPEFFECT_NONE
            };
        }
        Ok(())
    }

    fn DragLeave(&self) -> Result<()> {
        if self.active.replace(false) {
            self.emit("leave", &POINTL::default(), vec![]);
        }
        Ok(())
    }

    fn Drop(
        &self,
        obj: Ref<'_, IDataObject>,
        _: MODIFIERKEYS_FLAGS,
        pt: &POINTL,
        effect: *mut DROPEFFECT,
    ) -> Result<()> {
        unsafe {
            *effect = DROPEFFECT_NONE;
        }
        if !self.active.replace(false) {
            return Ok(());
        }
        let Some(data) = obj.as_ref() else {
            return Ok(());
        };
        if offers(data, CF_HDROP.0) {
            if let Some((_medium, files)) = paths(data) {
                let temp = std::env::temp_dir();
                let delayed =
                    self.copy_only.get() || files.iter().any(|p| is_within(p.as_ref(), &temp));
                if !delayed {
                    self.emit("drop", pt, files);
                    unsafe {
                        *effect = DROPEFFECT_COPY;
                    }
                } else if let Some(dest) = self.emit("resolve", pt, files) {
                    unsafe {
                        *effect = DROPEFFECT_COPY;
                    }
                    self.emit("refresh", pt, vec![dest]);
                }
                return Ok(());
            }
        }
        if let Some(dest) = self.emit("resolve", pt, vec![]) {
            match shell_copy(data, &dest, pt) {
                Ok(result) => {
                    unsafe {
                        *effect = result;
                    }
                    self.emit("refresh", pt, vec![dest]);
                }
                Err(e) => {
                    self.emit("error", pt, vec![e.to_string()]);
                }
            }
        }
        Ok(())
    }
}

/// Replace only the targets already registered by Wry. Its controller still
/// revokes these same child HWNDs on WM_DESTROY.
pub fn install(root: HWND, handler: impl Fn(Drag) -> Option<String> + 'static) {
    unsafe extern "system" fn visit(child: HWND, param: LPARAM) -> BOOL {
        let target = &*(param.0 as *const IDropTarget);
        if RevokeDragDrop(child).is_ok() {
            if let Err(e) = RegisterDragDrop(child, target) {
                tracing::warn!("OLE drop registration failed: {e}");
            }
        }
        true.into()
    }
    let target: IDropTarget = Target {
        root,
        handler: Rc::new(handler),
        active: Cell::new(false),
        copy_only: Cell::new(false),
    }
    .into();
    unsafe {
        let _ = EnumChildWindows(Some(root), Some(visit), LPARAM(&target as *const _ as _));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn temporary_files_survive_source_cleanup() {
        unsafe {
            windows::Win32::System::Ole::OleInitialize(None).unwrap();
        }
        let src = tempfile::tempdir().unwrap();
        let dst = tempfile::tempdir().unwrap();
        let file = src.path().join("archive member.txt");
        std::fs::write(&file, b"archive payload").unwrap();
        let data = crate::dragdrop::data_object(&[file]).unwrap();
        let dest = dst.path().to_str().unwrap().to_owned();
        let target: IDropTarget = Target {
            root: HWND::default(),
            active: Cell::new(false),
            copy_only: Cell::new(false),
            handler: Rc::new(move |drag| {
                if drag.kind != "resolve" {
                    return None;
                }
                let folder = dest.clone();
                resolve(2000, |reply| {
                    std::thread::spawn(move || {
                        let copied = drag.paths.first().and_then(|path| {
                            std::fs::copy(
                                path,
                                std::path::Path::new(&folder).join("archive member.txt"),
                            )
                            .ok()
                        });
                        reply.send(copied.map(|_| folder));
                    });
                })
            }),
        }
        .into();
        let mut effect = DROPEFFECT_COPY | DROPEFFECT_MOVE;
        unsafe {
            target
                .DragEnter(&data, MK_CONTROL, POINTL::default(), &mut effect)
                .unwrap();
            target
                .Drop(&data, MK_CONTROL, POINTL::default(), &mut effect)
                .unwrap();
        }
        assert_eq!(effect, DROPEFFECT_COPY);
        drop(data);
        src.close().unwrap();
        assert_eq!(
            std::fs::read(dst.path().join("archive member.txt")).unwrap(),
            b"archive payload"
        );
        drop(target);
        unsafe {
            windows::Win32::System::Ole::OleUninitialize();
        }
    }
}
