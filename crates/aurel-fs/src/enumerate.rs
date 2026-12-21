//! Fast streaming directory enumeration built on `FindFirstFileExW`
//! (`FindExInfoBasic` + `FIND_FIRST_EX_LARGE_FETCH`), which avoids short-name generation
//! and fetches entries in large kernel batches. Metadata comes for free with every entry,
//! so listing 100 000 files needs no extra syscalls.

use crate::entry::{attr, filetime_to_unix_ms, Entry, LinkKind};
use crate::error::{FsError, FsResult};
use crate::path::to_extended;
use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use windows::core::PCWSTR;
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_NO_MORE_FILES, HANDLE};
use windows::Win32::Storage::FileSystem::{
    FindClose, FindExInfoBasic, FindExSearchNameMatch, FindFirstFileExW, FindNextFileW,
    FIND_FIRST_EX_LARGE_FETCH, WIN32_FIND_DATAW,
};

struct FindHandle(HANDLE);
impl Drop for FindHandle {
    fn drop(&mut self) {
        unsafe {
            let _ = FindClose(self.0);
        }
    }
}

fn wide(p: &Path) -> Vec<u16> {
    p.as_os_str().encode_wide().chain(std::iter::once(0)).collect()
}

fn entry_from(data: &WIN32_FIND_DATAW) -> Option<Entry> {
    let len = data.cFileName.iter().position(|&c| c == 0).unwrap_or(data.cFileName.len());
    let raw = &data.cFileName[..len];
    if raw == [b'.' as u16] || raw == [b'.' as u16, b'.' as u16] {
        return None;
    }
    let name = String::from_utf16_lossy(raw);
    let attrs = data.dwFileAttributes;
    let link = LinkKind::from_tag(attrs, data.dwReserved0);
    let ft = |f: windows::Win32::Foundation::FILETIME| ((f.dwHighDateTime as u64) << 32) | f.dwLowDateTime as u64;
    let is_dir = attrs & attr::DIRECTORY != 0;
    Some(Entry {
        name,
        is_dir,
        size: if is_dir { 0 } else { ((data.nFileSizeHigh as u64) << 32) | data.nFileSizeLow as u64 },
        modified: filetime_to_unix_ms(ft(data.ftLastWriteTime)),
        created: filetime_to_unix_ms(ft(data.ftCreationTime)),
        attrs,
        link: link as u8,
    })
}

/// Enumerates `dir`, delivering entries to `sink` in batches of `batch_size`.
/// `sink` returning `false` or `cancel` becoming true stops enumeration early.
/// Returns the total number of entries delivered.
pub fn enumerate_dir(
    dir: &Path,
    batch_size: usize,
    cancel: Option<&AtomicBool>,
    mut sink: impl FnMut(Vec<Entry>) -> bool,
) -> FsResult<usize> {
    let ext = to_extended(dir)?;
    let pattern = wide(&ext.join("*"));
    let mut data = WIN32_FIND_DATAW::default();
    let handle = unsafe {
        FindFirstFileExW(
            PCWSTR(pattern.as_ptr()),
            FindExInfoBasic,
            &mut data as *mut _ as *mut _,
            FindExSearchNameMatch,
            None,
            FIND_FIRST_EX_LARGE_FETCH,
        )
    };
    let handle = match handle {
        Ok(h) => FindHandle(h),
        Err(e) => {
            let code = (e.code().0 as u32) & 0xFFFF;
            if code == ERROR_FILE_NOT_FOUND.0 {
                // Only happens for an empty drive root (no "." entry): verify the dir exists.
                return if dir.exists() { Ok(0) } else { Err(FsError::win32(3, dir)) };
            }
            return Err(FsError::win32(code, dir));
        }
    };

    let batch_size = batch_size.max(1);
    let mut batch = Vec::with_capacity(batch_size);
    let mut total = 0usize;
    loop {
        if let Some(e) = entry_from(&data) {
            batch.push(e);
            if batch.len() == batch_size {
                total += batch.len();
                if !sink(std::mem::replace(&mut batch, Vec::with_capacity(batch_size))) {
                    return Ok(total);
                }
                if cancel.is_some_and(|c| c.load(Ordering::Relaxed)) {
                    return Err(FsError::cancelled());
                }
            }
        }
        if let Err(e) = unsafe { FindNextFileW(handle.0, &mut data) } {
            let code = (e.code().0 as u32) & 0xFFFF;
            if code == ERROR_NO_MORE_FILES.0 {
                break;
            }
            return Err(FsError::win32(code, dir));
        }
    }
    total += batch.len();
    if !batch.is_empty() {
        sink(batch);
    }
    Ok(total)
}

/// Convenience: collect the whole directory.
pub fn read_dir_all(dir: &Path) -> FsResult<Vec<Entry>> {
    let mut out = Vec::new();
    enumerate_dir(dir, 4096, None, |b| {
        out.extend(b);
        true
    })?;
    Ok(out)
}

/// Only sub-directories (used by the column view and sidebar tree). Skips hidden/system when asked.
pub fn list_subdirs(dir: &Path, include_hidden: bool) -> FsResult<Vec<Entry>> {
    let mut out = read_dir_all(dir)?;
    out.retain(|e| e.is_dir && (include_hidden || !e.is_hidden()));
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn lists_files_and_dirs() {
        let t = tempfile::tempdir().unwrap();
        fs::write(t.path().join("a.txt"), b"hello").unwrap();
        fs::create_dir(t.path().join("sub")).unwrap();
        fs::write(t.path().join("Юникод 文件 🎵.mp3"), b"x").unwrap();
        let mut v = read_dir_all(t.path()).unwrap();
        v.sort_by(|a, b| a.name.cmp(&b.name));
        assert_eq!(v.len(), 3);
        let a = v.iter().find(|e| e.name == "a.txt").unwrap();
        assert_eq!(a.size, 5);
        assert!(!a.is_dir);
        assert!(a.modified > 1_600_000_000_000);
        assert!(v.iter().any(|e| e.name == "sub" && e.is_dir));
        assert!(v.iter().any(|e| e.name == "Юникод 文件 🎵.mp3"));
    }

    #[test]
    fn large_directory_in_batches() {
        let t = tempfile::tempdir().unwrap();
        for i in 0..10_000 {
            fs::File::create(t.path().join(format!("f{i:05}.bin"))).unwrap();
        }
        let mut batches = 0;
        let start = std::time::Instant::now();
        let n = enumerate_dir(t.path(), 1000, None, |b| {
            assert!(b.len() <= 1000);
            batches += 1;
            true
        })
        .unwrap();
        assert_eq!(n, 10_000);
        assert_eq!(batches, 10);
        assert!(start.elapsed().as_millis() < 2000, "enumeration too slow: {:?}", start.elapsed());
    }

    #[test]
    fn long_paths() {
        let t = tempfile::tempdir().unwrap();
        let mut p = to_extended(t.path()).unwrap();
        for i in 0..12 {
            p = p.join(format!("segment_{i}_{}", "x".repeat(20)));
        }
        fs::create_dir_all(&p).unwrap();
        fs::write(p.join("deep.txt"), b"deep").unwrap();
        assert!(crate::path::display_string(&p).len() > 300);
        let v = read_dir_all(&crate::path::display_path(&p)).unwrap();
        assert_eq!(v.len(), 1);
        assert_eq!(v[0].size, 4);
    }

    #[test]
    fn missing_dir_is_not_found() {
        let err = read_dir_all(Path::new(r"C:\definitely\not\here\aurel")).unwrap_err();
        assert_eq!(err.kind, crate::ErrorKind::NotFound);
    }

    #[test]
    fn early_stop() {
        let t = tempfile::tempdir().unwrap();
        for i in 0..50 {
            fs::File::create(t.path().join(format!("{i}"))).unwrap();
        }
        let n = enumerate_dir(t.path(), 10, None, |_| false).unwrap();
        assert_eq!(n, 10);
    }
}
