//! Windows integration that is opt-in and fully reversible:
//! - "Open folders in AUREL": an "Open in AUREL" verb on folders and drives, made the default
//!   verb, plus Win+E. Only per-user keys under HKCU\Software\Classes are written; turning it
//!   off (or uninstalling) deletes exactly those keys, which restores Explorer.
//! - Dark native menus (shell context menus, system menus) following AUREL's theme.

use windows::core::{HSTRING, PCSTR, PCWSTR};
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
use windows::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteTreeW, RegDeleteValueW, RegGetValueW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ, RRF_RT_REG_SZ,
};
use windows::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};

const VERB: &str = "aurel";
const CLASSES: &str = r"Software\Classes";
/// Win+E opens "Home" / This PC through this class.
const WIN_E: &str = r"Software\Classes\CLSID\{52205fd8-5dfb-447d-801a-d0b52f2e83e1}";

fn set_value(key: &str, name: Option<&str>, value: &str) -> windows::core::Result<()> {
    unsafe {
        let mut h = HKEY::default();
        RegCreateKeyExW(HKEY_CURRENT_USER, &HSTRING::from(key), None, PCWSTR::null(), REG_OPTION_NON_VOLATILE, KEY_WRITE, None, &mut h, None).ok()?;
        let wide: Vec<u16> = value.encode_utf16().chain(Some(0)).collect();
        let bytes = std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2);
        let n = name.map(HSTRING::from);
        let r = RegSetValueExW(h, n.as_ref().map(|n| PCWSTR(n.as_ptr())).unwrap_or(PCWSTR::null()), None, REG_SZ, Some(bytes));
        let _ = RegCloseKey(h);
        r.ok()
    }
}

fn get_value(key: &str, name: Option<&str>) -> Option<String> {
    unsafe {
        let mut buf = vec![0u16; 2048];
        let mut len = (buf.len() * 2) as u32;
        let n = name.map(HSTRING::from);
        let r = RegGetValueW(
            HKEY_CURRENT_USER,
            &HSTRING::from(key),
            n.as_ref().map(|n| PCWSTR(n.as_ptr())).unwrap_or(PCWSTR::null()),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr() as *mut _),
            Some(&mut len),
        );
        if r != ERROR_SUCCESS {
            return None;
        }
        let chars = (len as usize / 2).saturating_sub(1);
        Some(String::from_utf16_lossy(&buf[..chars]))
    }
}

fn delete_tree(key: &str) {
    unsafe {
        let r = RegDeleteTreeW(HKEY_CURRENT_USER, &HSTRING::from(key));
        if r != ERROR_SUCCESS && r != ERROR_FILE_NOT_FOUND {
            tracing::warn!("couldn't delete HKCU\\{key}: {r:?}");
        }
        // RegDeleteTreeW leaves the key itself
        let _ = windows::Win32::System::Registry::RegDeleteKeyW(HKEY_CURRENT_USER, &HSTRING::from(key));
    }
}

fn delete_value(key: &str, name: Option<&str>) {
    unsafe {
        let mut h = HKEY::default();
        if windows::Win32::System::Registry::RegOpenKeyExW(HKEY_CURRENT_USER, &HSTRING::from(key), None, KEY_WRITE, &mut h) == ERROR_SUCCESS {
            let n = name.map(HSTRING::from);
            let _ = RegDeleteValueW(h, n.as_ref().map(|n| PCWSTR(n.as_ptr())).unwrap_or(PCWSTR::null()));
            let _ = RegCloseKey(h);
        }
    }
}

fn notify() {
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST, None, None) };
}

/// Whether folders currently open in AUREL by default (for this user).
pub fn is_default_manager() -> bool {
    get_value(&format!(r"{CLASSES}\Directory\shell"), None).is_some_and(|v| v.eq_ignore_ascii_case(VERB))
}

/// Makes AUREL open folders, drives and Win+E. `label` is the menu text ("Open in AUREL").
pub fn set_default_manager(exe: &str, label: &str) -> windows::core::Result<()> {
    let command = format!("\"{exe}\" \"%1\"");
    for class in ["Directory", "Drive"] {
        let verb = format!(r"{CLASSES}\{class}\shell\{VERB}");
        set_value(&verb, None, label)?;
        set_value(&verb, Some("Icon"), &format!("\"{exe}\",0"))?;
        set_value(&format!(r"{verb}\command"), None, &command)?;
        set_value(&format!(r"{CLASSES}\{class}\shell"), None, VERB)?;
    }
    // Win+E and "This PC" open a new AUREL window
    set_value(&format!(r"{WIN_E}\shell\opennewwindow\command"), None, &format!("\"{exe}\""))?;
    set_value(&format!(r"{WIN_E}\shell\opennewwindow\command"), Some("DelegateExecute"), "")?;
    notify();
    Ok(())
}

/// Removes everything `set_default_manager` wrote; Explorer is the default again.
pub fn unset_default_manager() {
    for class in ["Directory", "Drive"] {
        delete_tree(&format!(r"{CLASSES}\{class}\shell\{VERB}"));
        let shell = format!(r"{CLASSES}\{class}\shell");
        if get_value(&shell, None).is_some_and(|v| v.eq_ignore_ascii_case(VERB)) {
            delete_value(&shell, None);
        }
    }
    delete_tree(WIN_E);
    notify();
}

/* ---------------- dark native menus ---------------- */

/// `SetPreferredAppMode` (uxtheme ordinal 135): 0 default, 1 allow dark (follow the system),
/// 2 force dark, 3 force light. Undocumented but stable since Windows 10 1903; Explorer and
/// most file managers use it. Fails silently where it is missing.
pub fn set_menu_theme(mode: &str) {
    let m: i32 = match mode {
        "dark" => 2,
        "light" => 3,
        _ => 1,
    };
    unsafe {
        let Ok(lib) = LoadLibraryW(&HSTRING::from("uxtheme.dll")) else { return };
        let set = GetProcAddress(lib, PCSTR(135usize as *const u8));
        let flush = GetProcAddress(lib, PCSTR(136usize as *const u8));
        if let Some(set) = set {
            let set: extern "system" fn(i32) -> i32 = std::mem::transmute(set);
            set(m);
        }
        if let Some(flush) = flush {
            let flush: extern "system" fn() = std::mem::transmute(flush);
            flush();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "writes HKCU; run locally with --include-ignored"]
    fn default_manager_roundtrip() {
        let was = is_default_manager();
        set_default_manager(r"C:\Program Files\AUREL\aurel.exe", "Open in AUREL").unwrap();
        assert!(is_default_manager());
        assert_eq!(get_value(r"Software\Classes\Directory\shell\aurel\command", None).unwrap(), "\"C:\\Program Files\\AUREL\\aurel.exe\" \"%1\"");
        assert_eq!(get_value(r"Software\Classes\Drive\shell", None).unwrap(), "aurel");
        unset_default_manager();
        assert!(!is_default_manager());
        assert!(get_value(r"Software\Classes\Directory\shell\aurel", None).is_none());
        assert!(get_value(r"Software\Classes\Drive\shell", None).is_none());
        assert!(get_value(&format!(r"{WIN_E}\shell\opennewwindow\command"), None).is_none());
        if was {
            eprintln!("note: AUREL was the default before the test; it isn't now");
        }
        set_menu_theme("dark");
        set_menu_theme("system");
    }
}
