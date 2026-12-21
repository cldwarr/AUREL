//! NTFS details Explorer hides behind tabs or shows nowhere: the access control list (who may
//! do what), alternate data streams (including the "downloaded from the internet" mark) and
//! hard links. Everything here only reads, except `unblock` and `create_hard_link`.

use aurel_fs::path::{display_string, to_extended};
use aurel_fs::{ErrorKind, FsError, FsResult};
use serde::Serialize;
use std::path::Path;
use windows::core::{HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{CloseHandle, LocalFree, ERROR_HANDLE_EOF, ERROR_SUCCESS, HANDLE, HLOCAL};
use windows::Win32::Security::Authorization::{ConvertSidToStringSidW, GetNamedSecurityInfoW, SE_FILE_OBJECT};
use windows::Win32::Security::{
    GetAce, GetSecurityDescriptorControl, LookupAccountSidW, ACCESS_ALLOWED_ACE, ACE_HEADER, ACL, DACL_SECURITY_INFORMATION, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR,
    PSID, SID_NAME_USE,
};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FindClose, FindFirstFileNameW, FindFirstStreamW, FindNextFileNameW, FindNextStreamW, GetFileInformationByHandle, GetVolumePathNameW, BY_HANDLE_FILE_INFORMATION,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FindStreamInfoStandard, OPEN_EXISTING, WIN32_FIND_STREAM_DATA,
};

fn err(e: windows::core::Error, path: &Path) -> FsError {
    let kind = if e.code().0 as u32 == 0x8007_0005 { ErrorKind::PermissionDenied } else { ErrorKind::Io };
    FsError::new(kind, e.message()).with_path(path)
}

fn wide(path: &Path) -> FsResult<HSTRING> {
    Ok(HSTRING::from(to_extended(path)?.as_os_str()))
}

/* ---------------- access control ---------------- */

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Ace {
    /// "DOMAIN\name", or the SID string when the account can't be resolved.
    pub account: String,
    pub sid: String,
    pub allow: bool,
    /// "full" | "modify" | "readExecute" | "read" | "write" | "special"
    pub level: &'static str,
    pub mask: u32,
    pub inherited: bool,
    /// For folders: what the entry applies to ("this" | "all" | "thisAndSubfolders" |
    /// "thisAndFiles" | "subfoldersAndFiles" | "subfolders" | "files").
    pub scope: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Security {
    pub owner: String,
    /// The list doesn't inherit from the parent folder.
    pub protected: bool,
    pub entries: Vec<Ace>,
}

fn sid_string(sid: PSID) -> String {
    unsafe {
        let mut s = PWSTR::null();
        if ConvertSidToStringSidW(sid, &mut s).is_err() {
            return String::new();
        }
        let out = s.to_string().unwrap_or_default();
        let _ = LocalFree(Some(HLOCAL(s.0 as _)));
        out
    }
}

fn account_name(sid: PSID) -> String {
    unsafe {
        let (mut n, mut d) = (256u32, 256u32);
        let mut name = vec![0u16; n as usize];
        let mut dom = vec![0u16; d as usize];
        let mut use_ = SID_NAME_USE(0);
        if LookupAccountSidW(PCWSTR::null(), sid, Some(PWSTR(name.as_mut_ptr())), &mut n, Some(PWSTR(dom.as_mut_ptr())), &mut d, &mut use_).is_ok() {
            let name = String::from_utf16_lossy(&name[..n as usize]);
            let dom = String::from_utf16_lossy(&dom[..d as usize]);
            return if dom.is_empty() { name } else { format!("{dom}\\{name}") };
        }
        sid_string(sid)
    }
}

/// File-specific rights a generic right stands for (FILE_GENERIC_* mapping).
fn map_generic(mut m: u32) -> u32 {
    const GENERIC_ALL: u32 = 0x1000_0000;
    const GENERIC_EXECUTE: u32 = 0x2000_0000;
    const GENERIC_WRITE: u32 = 0x4000_0000;
    const GENERIC_READ: u32 = 0x8000_0000;
    if m & GENERIC_ALL != 0 {
        m |= 0x1F_01FF;
    }
    if m & GENERIC_READ != 0 {
        m |= 0x12_0089;
    }
    if m & GENERIC_WRITE != 0 {
        m |= 0x12_0116;
    }
    if m & GENERIC_EXECUTE != 0 {
        m |= 0x12_00A0;
    }
    m & 0x0FFF_FFFF
}

/// The closest of the named permission levels Explorer's Security tab shows.
fn level(mask: u32) -> &'static str {
    let m = map_generic(mask);
    let has = |bits: u32| m & bits == bits;
    if has(0x1F_01FF) {
        "full"
    } else if has(0x13_01BF) {
        "modify"
    } else if has(0x12_00A9) {
        "readExecute"
    } else if has(0x12_0089) {
        "read"
    } else if has(0x10_0116) {
        "write"
    } else {
        "special"
    }
}

fn scope(flags: u8) -> &'static str {
    const OI: u8 = 0x1; // files inherit
    const CI: u8 = 0x2; // folders inherit
    const IO: u8 = 0x8; // not for the object itself
    match (flags & OI != 0, flags & CI != 0, flags & IO != 0) {
        (false, false, _) => "this",
        (true, true, false) => "all",
        (false, true, false) => "thisAndSubfolders",
        (true, false, false) => "thisAndFiles",
        (true, true, true) => "subfoldersAndFiles",
        (false, true, true) => "subfolders",
        (true, false, true) => "files",
    }
}

/// Owner and access control entries of a file or folder.
pub fn security(path: &Path) -> FsResult<Security> {
    let name = wide(path)?;
    unsafe {
        let mut owner = PSID::default();
        let mut dacl: *mut ACL = std::ptr::null_mut();
        let mut sd = PSECURITY_DESCRIPTOR::default();
        let r = GetNamedSecurityInfoW(&name, SE_FILE_OBJECT, OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION, Some(&mut owner), None, Some(&mut dacl), None, &mut sd);
        if r != ERROR_SUCCESS {
            return Err(err(windows::core::Error::from(r.to_hresult()), path));
        }
        let mut control = 0u16;
        let mut rev = 0u32;
        let _ = GetSecurityDescriptorControl(sd, &mut control, &mut rev);
        let mut entries = Vec::new();
        if !dacl.is_null() {
            for i in 0..(*dacl).AceCount as u32 {
                let mut ace: *mut core::ffi::c_void = std::ptr::null_mut();
                if GetAce(dacl, i, &mut ace).is_err() {
                    continue;
                }
                let header = &*(ace as *const ACE_HEADER);
                // 0 = allowed, 1 = denied (same layout); object and callback ACEs are rare on files
                if header.AceType > 1 {
                    continue;
                }
                let a = &*(ace as *const ACCESS_ALLOWED_ACE);
                let sid = PSID(&a.SidStart as *const u32 as *mut _);
                entries.push(Ace {
                    account: account_name(sid),
                    sid: sid_string(sid),
                    allow: header.AceType == 0,
                    level: level(a.Mask),
                    mask: a.Mask,
                    inherited: header.AceFlags & 0x10 != 0,
                    scope: scope(header.AceFlags),
                });
            }
        }
        let owner = if owner.0.is_null() { String::new() } else { account_name(owner) };
        let _ = LocalFree(Some(HLOCAL(sd.0)));
        Ok(Security { owner, protected: control & 0x1000 != 0, entries })
    }
}

/* ---------------- alternate data streams ---------------- */

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stream {
    /// Without the ":$DATA" suffix; the main stream (empty name) is not listed.
    pub name: String,
    pub size: u64,
}

/// Named data streams of a file or folder (empty on file systems without them).
pub fn streams(path: &Path) -> FsResult<Vec<Stream>> {
    let name = wide(path)?;
    let mut out = Vec::new();
    unsafe {
        let mut data = WIN32_FIND_STREAM_DATA::default();
        let h = match FindFirstStreamW(&name, FindStreamInfoStandard, &mut data as *mut _ as *mut _, None) {
            Ok(h) => h,
            // ERROR_HANDLE_EOF: no streams at all (folders, FAT drives)
            Err(e) if e.code() == ERROR_HANDLE_EOF.to_hresult() || e.code().0 as u32 == 0x8007_0001 => return Ok(out),
            Err(e) => return Err(err(e, path)),
        };
        loop {
            let n = data.cStreamName.iter().position(|&c| c == 0).unwrap_or(data.cStreamName.len());
            let raw = String::from_utf16_lossy(&data.cStreamName[..n]);
            let s = raw.strip_suffix(":$DATA").unwrap_or(&raw).trim_start_matches(':').to_string();
            if !s.is_empty() {
                out.push(Stream { name: s, size: data.StreamSize as u64 });
            }
            if FindNextStreamW(h, &mut data as *mut _ as *mut _).is_err() {
                break;
            }
        }
        let _ = FindClose(h);
    }
    Ok(out)
}

/// Contents of a small stream (for showing where a download came from).
pub fn read_stream(path: &Path, stream: &str, max: usize) -> FsResult<String> {
    if stream.contains(['\\', '/', ':']) {
        return Err(FsError::new(ErrorKind::InvalidName, "Invalid stream name.").with_path(path));
    }
    let full = format!("{}:{stream}", display_string(&to_extended(path)?));
    let bytes = std::fs::read(&full).map_err(|e| FsError::io(e, path))?;
    Ok(String::from_utf8_lossy(&bytes[..bytes.len().min(max)]).into_owned())
}

/// Removes the "downloaded from the internet" mark (the Zone.Identifier stream), like the
/// Unblock checkbox in Explorer's properties.
pub fn unblock(path: &Path) -> FsResult<()> {
    let full = format!("{}:Zone.Identifier", display_string(&to_extended(path)?));
    match std::fs::remove_file(&full) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(FsError::io(e, path)),
    }
}

/* ---------------- hard links ---------------- */

fn open_meta(path: &Path) -> FsResult<HANDLE> {
    let name = wide(path)?;
    unsafe {
        CreateFileW(&name, FILE_READ_ATTRIBUTES.0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, None, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, None).map_err(|e| err(e, path))
    }
}

/// How many names (hard links) the file has; 1 for ordinary files.
pub fn link_count(path: &Path) -> FsResult<u32> {
    let h = open_meta(path)?;
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    let r = unsafe { GetFileInformationByHandle(h, &mut info) };
    unsafe {
        let _ = CloseHandle(h);
    }
    r.map_err(|e| err(e, path))?;
    Ok(info.nNumberOfLinks)
}

/// Every path of the file (all its hard links), including `path` itself.
pub fn hard_links(path: &Path) -> FsResult<Vec<String>> {
    let name = wide(path)?;
    // links are reported without the drive: put the volume of `path` in front
    let mut vol = vec![0u16; 1024];
    unsafe { GetVolumePathNameW(&name, &mut vol) }.map_err(|e| err(e, path))?;
    let vn = vol.iter().position(|&c| c == 0).unwrap_or(0);
    let volume = String::from_utf16_lossy(&vol[..vn]);
    let volume = volume.trim_start_matches(r"\\?\").trim_end_matches('\\').to_string();
    let mut out = Vec::new();
    unsafe {
        let mut buf = vec![0u16; 32_768];
        let mut len = buf.len() as u32;
        let h = FindFirstFileNameW(&name, 0, &mut len, PWSTR(buf.as_mut_ptr())).map_err(|e| err(e, path))?;
        loop {
            let n = buf.iter().position(|&c| c == 0).unwrap_or(0);
            out.push(format!("{volume}{}", String::from_utf16_lossy(&buf[..n])));
            len = buf.len() as u32;
            buf.fill(0);
            if FindNextFileNameW(h, &mut len, PWSTR(buf.as_mut_ptr())).is_err() {
                break;
            }
        }
        let _ = FindClose(h);
    }
    Ok(out)
}

/// Gives `existing` another name at `link` (same volume; never replaces an existing item).
pub fn create_hard_link(existing: &Path, link: &Path) -> FsResult<()> {
    if link.exists() {
        return Err(FsError::new(ErrorKind::AlreadyExists, "An item with this name already exists.").with_path(link));
    }
    std::fs::hard_link(to_extended(existing)?, to_extended(link)?).map_err(|e| FsError::io(e, link))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn streams_links_and_acl() {
        let t = tempfile::tempdir().unwrap();
        let f = t.path().join("файл.txt");
        std::fs::write(&f, b"main").unwrap();
        // no named streams yet
        assert!(streams(&f).unwrap().is_empty());
        std::fs::write(format!("{}:Zone.Identifier", f.display()), b"[ZoneTransfer]\r\nZoneId=3\r\n").unwrap();
        std::fs::write(format!("{}:notes", f.display()), b"hello").unwrap();
        let s = streams(&f).unwrap();
        assert_eq!(s.len(), 2, "{s:?}");
        assert_eq!(s.iter().find(|x| x.name == "notes").map(|x| x.size), Some(5), "{s:?}");
        assert!(read_stream(&f, "Zone.Identifier", 1000).unwrap().contains("ZoneId=3"));
        assert!(read_stream(&f, "..\\x", 10).is_err());
        unblock(&f).unwrap();
        assert_eq!(streams(&f).unwrap().len(), 1);
        unblock(&f).unwrap(); // nothing left to remove is fine
        assert_eq!(std::fs::read(&f).unwrap(), b"main");

        assert_eq!(link_count(&f).unwrap(), 1);
        let l = t.path().join("sub");
        std::fs::create_dir(&l).unwrap();
        let link = l.join("второе имя.txt");
        create_hard_link(&f, &link).unwrap();
        assert!(create_hard_link(&f, &link).is_err(), "must not replace");
        assert_eq!(link_count(&f).unwrap(), 2);
        let mut names = hard_links(&f).unwrap();
        names.sort();
        assert_eq!(names.len(), 2, "{names:?}");
        assert!(names.iter().all(|n| Path::new(n).exists()), "{names:?}");
        std::fs::write(&link, b"changed").unwrap();
        assert_eq!(std::fs::read(&f).unwrap(), b"changed");

        let sec = security(&f).unwrap();
        assert!(!sec.owner.is_empty());
        assert!(!sec.entries.is_empty());
        assert!(sec.entries.iter().any(|e| e.allow && e.level == "full"), "{sec:?}");
        let dir = security(t.path()).unwrap();
        assert!(dir.entries.iter().any(|e| e.scope != "this"), "{dir:?}");
    }

    #[test]
    fn levels() {
        assert_eq!(level(0x1F_01FF), "full");
        assert_eq!(level(0x1000_0000), "full");
        assert_eq!(level(0x13_01BF), "modify");
        assert_eq!(level(0x12_00A9), "readExecute");
        assert_eq!(level(0x8000_0000), "read");
        assert_eq!(level(0x0000_0001), "special");
        assert_eq!(scope(0x3), "all");
        assert_eq!(scope(0xB), "subfoldersAndFiles");
        assert_eq!(scope(0x0), "this");
    }
}
