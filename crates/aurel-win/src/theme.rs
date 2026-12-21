//! System appearance: accent color, transparency preference, light/dark.

use crate::com::wide;
use serde::Serialize;
use windows::core::PCWSTR;
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};

fn reg_dword(key: &str, value: &str) -> Option<u32> {
    let (k, v) = (wide(key), wide(value));
    let mut data = 0u32;
    let mut size = 4u32;
    unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            PCWSTR(k.as_ptr()),
            PCWSTR(v.as_ptr()),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut data as *mut _ as *mut _),
            Some(&mut size),
        )
        .ok()
        .ok()?;
    }
    Some(data)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemAppearance {
    /// `#rrggbb`
    pub accent: String,
    pub transparency: bool,
    pub dark: bool,
    /// Windows 11 (build >= 22000): Mica available.
    pub mica: bool,
}

pub fn appearance() -> SystemAppearance {
    const PERSONALIZE: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";
    let accent = reg_dword(r"Software\Microsoft\Windows\CurrentVersion\Explorer\Accent", "AccentColorMenu")
        .or_else(|| reg_dword(r"Software\Microsoft\Windows\DWM", "AccentColor"))
        .map(|abgr| format!("#{:02x}{:02x}{:02x}", abgr & 0xFF, (abgr >> 8) & 0xFF, (abgr >> 16) & 0xFF))
        .unwrap_or_else(|| "#0a84ff".into());
    SystemAppearance {
        accent,
        transparency: reg_dword(PERSONALIZE, "EnableTransparency").unwrap_or(1) != 0,
        dark: reg_dword(PERSONALIZE, "AppsUseLightTheme").map(|v| v == 0).unwrap_or(false),
        mica: windows_build() >= 22000,
    }
}

/// The image file of the desktop wallpaper, or `None` for a plain colour.
pub fn desktop_wallpaper() -> Option<String> {
    use windows::Win32::UI::WindowsAndMessaging::{SystemParametersInfoW, SPI_GETDESKWALLPAPER, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS};
    let mut buf = [0u16; 1024];
    unsafe { SystemParametersInfoW(SPI_GETDESKWALLPAPER, buf.len() as u32, Some(buf.as_mut_ptr() as *mut _), SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0)) }.ok()?;
    let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    let path = String::from_utf16_lossy(&buf[..len]);
    (!path.is_empty() && std::path::Path::new(&path).is_file()).then_some(path)
}

pub fn windows_build() -> u32 {
    let k = wide(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
    let v = wide("CurrentBuildNumber");
    let mut buf = [0u16; 32];
    let mut size = (buf.len() * 2) as u32;
    unsafe {
        if RegGetValueW(
            windows::Win32::System::Registry::HKEY_LOCAL_MACHINE,
            PCWSTR(k.as_ptr()),
            PCWSTR(v.as_ptr()),
            windows::Win32::System::Registry::RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr() as *mut _),
            Some(&mut size),
        )
        .is_err()
        {
            return 0;
        }
    }
    let len = buf.iter().position(|&c| c == 0).unwrap_or(0);
    String::from_utf16_lossy(&buf[..len]).parse().unwrap_or(0)
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "needs an interactive Windows desktop (shell, Recycle Bin, DWM); run locally with --include-ignored"]
    fn reads_appearance() {
        let a = super::appearance();
        assert!(a.accent.starts_with('#') && a.accent.len() == 7);
        assert!(super::windows_build() > 10000);
    }
}
