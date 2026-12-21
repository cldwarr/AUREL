//! AUREL Windows integration layer.
//!
//! Everything that needs the Win32 Shell or COM lives here, behind small, testable
//! functions. Shell calls must run on STA threads — see [`com::StaPool`].

pub mod clipboard;
pub mod com;
pub mod dragdrop;
pub mod everything;
pub mod icons;
pub mod menu;
pub mod places;
pub mod recycle;
pub mod shell;
pub mod theme;

pub use windows::Win32::Foundation::HWND;

/// Converts a raw window handle (e.g. from Tauri, which may use another `windows` version).
pub fn hwnd_from_raw(raw: isize) -> HWND {
    HWND(raw as *mut core::ffi::c_void)
}
