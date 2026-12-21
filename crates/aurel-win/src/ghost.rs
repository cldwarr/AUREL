//! The picture of a tab that follows the cursor while it is dragged between windows.
//!
//! A web page cannot draw outside its own window, so this is a small layered window that takes no
//! input and no focus. All functions must be called on the UI thread.

use std::cell::Cell;
use windows::core::w;
use windows::Win32::Foundation::{COLORREF, HWND, POINT, SIZE};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, SelectObject, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    BLENDFUNCTION, DIB_RGB_COLORS,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::*;

/// Larger pictures than this are refused (pixels per side).
const MAX_SIDE: i32 = 2048;

thread_local! {
    static GHOST: Cell<Option<(isize, i32, i32)>> = const { Cell::new(None) };
}

pub fn cursor() -> (i32, i32) {
    let mut p = POINT::default();
    // SAFETY: plain out-parameter.
    let _ = unsafe { GetCursorPos(&mut p) };
    (p.x, p.y)
}

/// The top-level window under the cursor (the ghost itself is transparent to this).
pub fn window_under_cursor() -> Option<isize> {
    let (x, y) = cursor();
    // SAFETY: no pointers are passed; a null result is handled.
    let root = unsafe { GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT) };
    (!root.is_invalid()).then_some(root.0 as isize)
}

/// Straight RGBA (as a canvas gives it) → premultiplied BGRA (as layered windows want it).
fn to_premultiplied_bgra(rgba: &[u8]) -> Vec<u8> {
    let mul = |c: u8, a: u8| ((c as u32 * a as u32 + 127) / 255) as u8;
    rgba.chunks_exact(4).flat_map(|p| [mul(p[2], p[3]), mul(p[1], p[3]), mul(p[0], p[3]), p[3]]).collect()
}

/// Shows `rgba` (`w` × `h` pixels) with its point (`hot_x`, `hot_y`) at the cursor.
pub fn show(rgba: &[u8], w: i32, h: i32, hot_x: i32, hot_y: i32) -> bool {
    hide();
    if !(1..=MAX_SIDE).contains(&w) || !(1..=MAX_SIDE).contains(&h) || rgba.len() != (w as usize) * (h as usize) * 4 {
        return false;
    }
    let bgra = to_premultiplied_bgra(rgba);
    let (cx, cy) = cursor();
    // SAFETY: the bitmap has exactly w*h*4 bytes, checked above; every GDI object is released below;
    // the system class "Static" needs no registration and no window procedure of ours.
    unsafe {
        let Ok(module) = GetModuleHandleW(None) else { return false };
        let ex = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOPMOST | WS_EX_TOOLWINDOW;
        let Ok(hwnd) = CreateWindowExW(ex, w!("Static"), w!(""), WS_POPUP, cx - hot_x, cy - hot_y, w, h, None, None, Some(module.into()), None) else {
            return false;
        };
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h, // top-down
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let dc = CreateCompatibleDC(None);
        let mut bits = std::ptr::null_mut();
        let drawn = match CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0) {
            Ok(bitmap) if !bits.is_null() => {
                std::ptr::copy_nonoverlapping(bgra.as_ptr(), bits as *mut u8, bgra.len());
                let old = SelectObject(dc, bitmap.into());
                let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, BlendFlags: 0, SourceConstantAlpha: 255, AlphaFormat: AC_SRC_ALPHA as u8 };
                let (size, origin) = (SIZE { cx: w, cy: h }, POINT::default());
                let ok = UpdateLayeredWindow(hwnd, None, None, Some(&size), Some(dc), Some(&origin), COLORREF(0), Some(&blend), ULW_ALPHA).is_ok();
                SelectObject(dc, old);
                let _ = DeleteObject(bitmap.into());
                ok
            }
            _ => false,
        };
        let _ = DeleteDC(dc);
        if !drawn {
            let _ = DestroyWindow(hwnd);
            return false;
        }
        let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        GHOST.set(Some((hwnd.0 as isize, hot_x, hot_y)));
    }
    true
}

/// Moves the ghost to the cursor.
pub fn follow() {
    if let Some((hwnd, hx, hy)) = GHOST.get() {
        let (x, y) = cursor();
        // SAFETY: the handle is ours and is cleared when the window is destroyed.
        let _ = unsafe { SetWindowPos(HWND(hwnd as *mut _), None, x - hx, y - hy, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE) };
    }
}

pub fn hide() {
    if let Some((hwnd, ..)) = GHOST.take() {
        // SAFETY: created by `show` on this same thread.
        let _ = unsafe { DestroyWindow(HWND(hwnd as *mut _)) };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn premultiplies_and_swaps() {
        assert_eq!(to_premultiplied_bgra(&[255, 128, 0, 255, 200, 100, 50, 0, 255, 255, 255, 128]), [0, 128, 255, 255, 0, 0, 0, 0, 128, 128, 128, 128]);
    }

    #[test]
    fn refuses_wrong_sizes() {
        assert!(!show(&[0; 16], 2, 3, 0, 0));
        assert!(!show(&[], 0, 0, 0, 0));
        assert!(!show(&[0; 4], -1, -1, 0, 0));
    }
}
