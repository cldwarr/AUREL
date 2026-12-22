//! Known folders, drives and volume information.

use crate::com::{take_pwstr, wide};
use serde::Serialize;
use std::time::Duration;
use windows::core::{GUID, PCWSTR};
use windows::Win32::Storage::FileSystem::{GetDiskFreeSpaceExW, GetDriveTypeW, GetLogicalDrives, GetVolumeInformationW};
use windows::Win32::UI::Shell::{
    FOLDERID_Desktop, FOLDERID_Documents, FOLDERID_Downloads, FOLDERID_Music, FOLDERID_Pictures, FOLDERID_Profile,
    FOLDERID_Videos, SHGetKnownFolderPath, KF_FLAG_DEFAULT,
};

#[derive(Debug, Clone, Serialize)]
pub struct KnownFolder {
    pub id: &'static str,
    pub path: String,
}

fn known(id: &GUID) -> Option<String> {
    unsafe { SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None) }.ok().map(take_pwstr)
}

pub fn known_folders() -> Vec<KnownFolder> {
    let list: [(&'static str, &GUID); 7] = [
        ("home", &FOLDERID_Profile),
        ("desktop", &FOLDERID_Desktop),
        ("downloads", &FOLDERID_Downloads),
        ("documents", &FOLDERID_Documents),
        ("pictures", &FOLDERID_Pictures),
        ("music", &FOLDERID_Music),
        ("videos", &FOLDERID_Videos),
    ];
    list.iter().filter_map(|(id, g)| known(g).map(|path| KnownFolder { id, path })).collect()
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum DriveKind {
    Fixed,
    Removable,
    Network,
    Optical,
    Ram,
    Unknown,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Drive {
    pub path: String,
    pub letter: char,
    pub label: String,
    pub kind: DriveKind,
    pub file_system: String,
    pub total: u64,
    pub free: u64,
    /// false when the volume did not answer in time (disconnected network drive, empty card reader).
    pub ready: bool,
}

fn volume_info(root: &str) -> Option<(String, String, u64, u64)> {
    let w = wide(root);
    let mut label = [0u16; 261];
    let mut fs = [0u16; 261];
    unsafe {
        GetVolumeInformationW(PCWSTR(w.as_ptr()), Some(&mut label), None, None, None, Some(&mut fs)).ok()?;
    }
    let s = |b: &[u16]| String::from_utf16_lossy(&b[..b.iter().position(|&c| c == 0).unwrap_or(b.len())]);
    let (mut free, mut total) = (0u64, 0u64);
    unsafe {
        let _ = GetDiskFreeSpaceExW(PCWSTR(w.as_ptr()), Some(&mut free), Some(&mut total), None);
    }
    Some((s(&label), s(&fs), total, free))
}

/// Which drive letters there are, as bits. One cheap call that never waits for a disk.
pub fn drive_letters() -> u32 {
    unsafe { GetLogicalDrives() }
}

/// Lists drive letters. Volume queries run in parallel with a timeout so that a dead network
/// drive never stalls the sidebar.
pub fn drives() -> Vec<Drive> {
    let mask = unsafe { GetLogicalDrives() };
    let mut handles = Vec::new();
    for i in 0..26u32 {
        if mask & (1 << i) == 0 {
            continue;
        }
        let letter = (b'A' + i as u8) as char;
        let root = format!("{letter}:\\");
        let w = wide(&root);
        let kind = match unsafe { GetDriveTypeW(PCWSTR(w.as_ptr())) } {
            2 => DriveKind::Removable,
            3 => DriveKind::Fixed,
            4 => DriveKind::Network,
            5 => DriveKind::Optical,
            6 => DriveKind::Ram,
            _ => DriveKind::Unknown,
        };
        let (tx, rx) = std::sync::mpsc::channel();
        let r2 = root.clone();
        std::thread::spawn(move || {
            let _ = tx.send(volume_info(&r2));
        });
        handles.push((letter, root, kind, rx));
    }
    handles
        .into_iter()
        .map(|(letter, root, kind, rx)| {
            let info = rx.recv_timeout(Duration::from_millis(1500)).ok().flatten();
            let (label, file_system, total, free, ready) = match info {
                Some((l, f, t, fr)) => (l, f, t, fr, true),
                None => (String::new(), String::new(), 0, 0, false),
            };
            Drive { path: root, letter, label, kind, file_system, total, free, ready }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "needs an interactive Windows desktop (shell, Recycle Bin, DWM); run locally with --include-ignored"]
    fn has_system_drive_and_known_folders() {
        let d = super::drives();
        assert!(d.iter().any(|d| d.letter == 'C' && d.ready && d.total > 0));
        let k = super::known_folders();
        assert!(k.iter().any(|k| k.id == "downloads" && !k.path.is_empty()));
    }
}
