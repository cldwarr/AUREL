//! Safe single-item filesystem operations. Copy/move live in `aurel-transfer`;
//! recycle-bin deletion lives in `aurel-win` (it must go through the Shell).

use crate::entry::{attr, filetime_to_unix_ms, Entry, LinkKind};
use crate::enumerate::enumerate_dir;
use crate::error::{ErrorKind, FsError, FsResult};
use crate::path::{display_string, join_child, split_ext, to_extended, validate_name};
use serde::Serialize;
use std::fs;
use std::io::Read;
use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};

/// Metadata for a single path (properties panel, refresh of one row).
pub fn stat(path: &Path) -> FsResult<Entry> {
    let ext = to_extended(path)?;
    let md = fs::symlink_metadata(&ext).map_err(|e| FsError::io(e, path))?;
    let attrs = md.file_attributes();
    let ft = md.file_type();
    // std reports both symlinks and junctions as name-surrogate reparse points ("symlink");
    // directory listings (FindFirstFileExW) carry the exact reparse tag.
    let link = if ft.is_symlink() { LinkKind::Symlink } else { LinkKind::None };
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| display_string(path));
    let is_dir = attrs & attr::DIRECTORY != 0;
    Ok(Entry {
        name,
        is_dir,
        size: if is_dir { 0 } else { md.file_size() },
        modified: filetime_to_unix_ms(md.last_write_time()),
        created: filetime_to_unix_ms(md.creation_time()),
        attrs,
        link: link as u8,
    })
}

/// Extended details for the properties panel.
#[derive(Debug, Serialize)]
pub struct Details {
    pub path: String,
    pub name: String,
    pub is_dir: bool,
    pub size: u64,
    pub modified: i64,
    pub created: i64,
    pub accessed: i64,
    pub attrs: u32,
    pub readonly: bool,
    pub hidden: bool,
    pub system: bool,
    pub link_target: Option<String>,
}

pub fn details(path: &Path) -> FsResult<Details> {
    let ext = to_extended(path)?;
    let md = fs::symlink_metadata(&ext).map_err(|e| FsError::io(e, path))?;
    let attrs = md.file_attributes();
    let link_target = if md.file_type().is_symlink() {
        fs::read_link(&ext).ok().map(|p| display_string(&p))
    } else {
        None
    };
    Ok(Details {
        path: display_string(path),
        name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| display_string(path)),
        is_dir: attrs & attr::DIRECTORY != 0,
        size: md.file_size(),
        modified: filetime_to_unix_ms(md.last_write_time()),
        created: filetime_to_unix_ms(md.creation_time()),
        accessed: filetime_to_unix_ms(md.last_access_time()),
        attrs,
        readonly: attrs & attr::READONLY != 0,
        hidden: attrs & attr::HIDDEN != 0,
        system: attrs & attr::SYSTEM != 0,
        link_target,
    })
}

/// Finds a free name in `dir`: `base`, then `base (2)`, `base (3)` … keeping the extension.
pub fn unique_name(dir: &Path, desired: &str) -> FsResult<String> {
    let ext_dir = to_extended(dir)?;
    if !ext_dir.join(desired).exists() {
        return Ok(desired.to_string());
    }
    let (stem, ext) = split_ext(desired);
    for i in 2..10_000 {
        let candidate = format!("{stem} ({i}){ext}");
        if !ext_dir.join(&candidate).exists() {
            return Ok(candidate);
        }
    }
    Err(FsError::new(ErrorKind::AlreadyExists, "Could not find a free name").with_path(dir))
}

/// Explorer-style copy name: `a - Copy.txt`, `a - Copy (2).txt`.
pub fn copy_name(dir: &Path, original: &str) -> FsResult<String> {
    let (stem, ext) = split_ext(original);
    unique_name(dir, &format!("{stem} - Copy{ext}"))
}

pub fn create_folder(parent: &Path, name: &str) -> FsResult<PathBuf> {
    let target = join_child(parent, name)?;
    fs::create_dir(to_extended(&target)?).map_err(|e| FsError::io(e, &target))?;
    Ok(target)
}

pub fn create_file(parent: &Path, name: &str) -> FsResult<PathBuf> {
    let target = join_child(parent, name)?;
    fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(to_extended(&target)?)
        .map_err(|e| FsError::io(e, &target))?;
    Ok(target)
}

/// Renames an item inside its directory. Never overwrites; case-only renames are allowed.
pub fn rename(path: &Path, new_name: &str) -> FsResult<PathBuf> {
    validate_name(new_name)?;
    let parent = path
        .parent()
        .ok_or_else(|| FsError::new(ErrorKind::Protected, "A drive root can't be renamed here.").with_path(path))?;
    let target = parent.join(new_name);
    let old_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    if old_name == new_name {
        return Ok(path.to_path_buf());
    }
    let src = to_extended(path)?;
    let dst = to_extended(&target)?;
    let case_only = old_name.to_lowercase() == new_name.to_lowercase();
    if !case_only && fs::symlink_metadata(&dst).is_ok() {
        return Err(FsError::new(ErrorKind::AlreadyExists, format!("“{new_name}” already exists in this folder.")).with_path(&target));
    }
    move_no_replace(&src, &dst).map_err(|e| FsError::io(e, path))?;
    Ok(target)
}

/// One planned rename of a batch.
#[derive(Debug, Clone, serde::Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenamePair {
    pub path: String,
    pub new_name: String,
}

/// Renames many items at once, all or nothing.
///
/// * Every new name is validated and every target checked before anything is touched: two items
///   may not end up with the same name, and an existing item outside the batch is never replaced.
/// * Chains and swaps (a→b, b→a) work because each item first moves to a unique temporary name in
///   its own folder, then to its final name.
/// * If any step fails, everything already renamed is moved back.
///
/// Returns the applied renames as (new path, original name) pairs, so the UI can undo them.
pub fn batch_rename(pairs: &[RenamePair]) -> FsResult<Vec<RenamePair>> {
    use std::collections::HashSet;
    let mut plan: Vec<(PathBuf, PathBuf)> = Vec::new(); // (source, final target)
    let mut sources: HashSet<String> = HashSet::new();
    for p in pairs {
        sources.insert(Path::new(&p.path).to_string_lossy().to_lowercase());
    }
    let mut targets: HashSet<String> = HashSet::new();
    for p in pairs {
        let src = PathBuf::from(&p.path);
        validate_name(&p.new_name).map_err(|e| e.with_path(&src))?;
        let parent = src
            .parent()
            .ok_or_else(|| FsError::new(ErrorKind::Protected, "A drive root can't be renamed here.").with_path(&src))?;
        crate::policy::check_destructive(&src)?;
        fs::symlink_metadata(to_extended(&src)?).map_err(|e| FsError::io(e, &src))?;
        let dst = parent.join(&p.new_name);
        let key = dst.to_string_lossy().to_lowercase();
        if !targets.insert(key.clone()) {
            return Err(FsError::new(ErrorKind::AlreadyExists, format!("“{}” already exists in this folder.", p.new_name)).with_path(&dst));
        }
        if src.file_name().map(|n| n.to_string_lossy() == p.new_name.as_str()).unwrap_or(false) {
            continue; // unchanged
        }
        // the target may only be occupied by an item that is itself being renamed away
        if !sources.contains(&key) && fs::symlink_metadata(to_extended(&dst)?).is_ok() {
            return Err(FsError::new(ErrorKind::AlreadyExists, format!("“{}” already exists in this folder.", p.new_name)).with_path(&dst));
        }
        plan.push((src, dst));
    }

    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    // phase 1: sources -> temporary names; phase 2: temporary -> final
    let mut temps: Vec<PathBuf> = Vec::with_capacity(plan.len());
    let undo_temps = |temps: &[PathBuf], plan: &[(PathBuf, PathBuf)]| {
        for (t, (src, _)) in temps.iter().zip(plan).rev() {
            if let (Ok(a), Ok(b)) = (to_extended(t), to_extended(src)) {
                let _ = move_no_replace(&a, &b);
            }
        }
    };
    for (i, (src, _)) in plan.iter().enumerate() {
        let tmp = src.with_file_name(format!(".aurel-rename-{stamp:x}-{i}"));
        if let Err(e) = move_no_replace(&to_extended(src)?, &to_extended(&tmp)?) {
            undo_temps(&temps, &plan);
            return Err(FsError::io(e, src));
        }
        temps.push(tmp);
    }
    let mut done = 0;
    for (tmp, (src, dst)) in temps.iter().zip(&plan) {
        if let Err(e) = move_no_replace(&to_extended(tmp)?, &to_extended(dst)?) {
            // roll back: finals -> temps, then temps -> sources
            for (t2, (_, d2)) in temps.iter().zip(&plan).take(done).rev() {
                if let (Ok(a), Ok(b)) = (to_extended(d2), to_extended(t2)) {
                    let _ = move_no_replace(&a, &b);
                }
            }
            undo_temps(&temps, &plan);
            return Err(FsError::io(e, src));
        }
        done += 1;
    }
    Ok(plan
        .iter()
        .map(|(src, dst)| RenamePair {
            path: display_string(dst),
            new_name: src.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
        })
        .collect())
}

/// `MoveFileExW` without `MOVEFILE_REPLACE_EXISTING` — atomic and never clobbers.
pub fn move_no_replace(src: &Path, dst: &Path) -> std::io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{MoveFileExW, MOVE_FILE_FLAGS};
    let w = |p: &Path| p.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<u16>>();
    let (s, d) = (w(src), w(dst));
    unsafe { MoveFileExW(PCWSTR(s.as_ptr()), PCWSTR(d.as_ptr()), MOVE_FILE_FLAGS(0)) }
        .map_err(|e| std::io::Error::from_raw_os_error((e.code().0 as u32 & 0xFFFF) as i32))
}

/// Permanently deletes items (no Recycle Bin). Links are removed, never followed.
/// Read-only files are deleted (Explorer semantics after confirmation in the UI).
pub fn delete_permanent(paths: &[PathBuf], cancel: Option<&AtomicBool>) -> FsResult<()> {
    for p in paths {
        if cancel.is_some_and(|c| c.load(Ordering::Relaxed)) {
            return Err(FsError::cancelled());
        }
        crate::policy::check_destructive(p)?;
        let ext = to_extended(p)?;
        let md = fs::symlink_metadata(&ext).map_err(|e| FsError::io(e, p))?;
        let is_dir_attr = md.file_attributes() & attr::DIRECTORY != 0;
        let res = if md.file_type().is_symlink() {
            // Remove the link itself; a directory link is removed with RemoveDirectory.
            if is_dir_attr { fs::remove_dir(&ext) } else { fs::remove_file(&ext) }
        } else if md.is_dir() {
            fs::remove_dir_all(&ext)
        } else {
            remove_file_force(&ext)
        };
        res.map_err(|e| FsError::io(e, p))?;
    }
    Ok(())
}

fn remove_file_force(p: &Path) -> std::io::Result<()> {
    match fs::remove_file(p) {
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
            let mut perm = fs::metadata(p)?.permissions();
            if perm.readonly() {
                #[allow(clippy::permissions_set_readonly_false)]
                perm.set_readonly(false);
                fs::set_permissions(p, perm)?;
                fs::remove_file(p)
            } else {
                Err(e)
            }
        }
        r => r,
    }
}

/// Sets / clears the user-editable attributes.
pub fn set_attributes(path: &Path, readonly: Option<bool>, hidden: Option<bool>) -> FsResult<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::{SetFileAttributesW, FILE_FLAGS_AND_ATTRIBUTES};
    let ext = to_extended(path)?;
    let md = fs::symlink_metadata(&ext).map_err(|e| FsError::io(e, path))?;
    let mut a = md.file_attributes();
    if let Some(r) = readonly {
        a = if r { a | attr::READONLY } else { a & !attr::READONLY };
    }
    if let Some(h) = hidden {
        a = if h { a | attr::HIDDEN } else { a & !attr::HIDDEN };
    }
    // Only these bits may be passed to SetFileAttributesW.
    a &= attr::READONLY | attr::HIDDEN | attr::SYSTEM | attr::ARCHIVE | attr::TEMPORARY | attr::OFFLINE | 0x2000;
    let w: Vec<u16> = ext.as_os_str().encode_wide().chain(Some(0)).collect();
    unsafe { SetFileAttributesW(PCWSTR(w.as_ptr()), FILE_FLAGS_AND_ATTRIBUTES(a)) }
        .map_err(|e| FsError::win32(e.code().0 as u32 & 0xFFFF, path))
}

#[derive(Debug, Default, Clone, Copy, Serialize)]
pub struct SizeInfo {
    pub bytes: u64,
    pub files: u64,
    pub dirs: u64,
    /// Directories that could not be read (permissions).
    pub skipped: u64,
}

/// Recursive size. Never follows symlinks/junctions (avoids cycles and double counting).
/// `progress` is called periodically with the running total.
pub fn folder_size(root: &Path, cancel: &AtomicBool, mut progress: impl FnMut(&SizeInfo)) -> FsResult<SizeInfo> {
    let mut info = SizeInfo::default();
    let mut stack = vec![root.to_path_buf()];
    let mut tick = 0u32;
    while let Some(dir) = stack.pop() {
        if cancel.load(Ordering::Relaxed) {
            return Err(FsError::cancelled());
        }
        let res = enumerate_dir(&dir, 2048, Some(cancel), |batch| {
            for e in batch {
                if e.is_dir {
                    info.dirs += 1;
                    if e.link == 0 {
                        stack.push(dir.join(&e.name));
                    }
                } else {
                    info.files += 1;
                    info.bytes += e.size;
                }
            }
            true
        });
        match res {
            Ok(_) => {}
            Err(e) if e.kind == ErrorKind::Cancelled => return Err(e),
            Err(_) => info.skipped += 1,
        }
        tick += 1;
        if tick % 64 == 0 {
            progress(&info);
        }
    }
    progress(&info);
    Ok(info)
}

/// SHA-256 of a file, streamed (constant memory), cancellable.
pub fn hash_sha256(path: &Path, cancel: &AtomicBool) -> FsResult<String> {
    use sha2::{Digest, Sha256};
    let mut f = fs::File::open(to_extended(path)?).map_err(|e| FsError::io(e, path))?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Err(FsError::cancelled());
        }
        let n = f.read(&mut buf).map_err(|e| FsError::io(e, path))?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

#[derive(Debug, Serialize)]
pub struct TextPreview {
    pub text: String,
    pub truncated: bool,
    pub binary: bool,
}

/// Reads the beginning of a file for preview. Detects UTF-16 (BOM) and binary content.
pub fn text_preview(path: &Path, max_bytes: usize) -> FsResult<TextPreview> {
    let mut f = fs::File::open(to_extended(path)?).map_err(|e| FsError::io(e, path))?;
    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
    let mut buf = vec![0u8; max_bytes.min(len as usize)];
    let mut read = 0;
    while read < buf.len() {
        let n = f.read(&mut buf[read..]).map_err(|e| FsError::io(e, path))?;
        if n == 0 {
            break;
        }
        read += n;
    }
    buf.truncate(read);
    let truncated = (read as u64) < len;
    let text = if buf.starts_with(&[0xFF, 0xFE]) || buf.starts_with(&[0xFE, 0xFF]) {
        let le = buf[0] == 0xFF;
        let units: Vec<u16> = buf[2..]
            .chunks_exact(2)
            .map(|c| if le { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) })
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        let body = buf.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&buf);
        let sample = &body[..body.len().min(8192)];
        let control = sample.iter().filter(|&&b| b == 0 || (b < 9) || (b > 13 && b < 32 && b != 27)).count();
        if !sample.is_empty() && (sample.contains(&0) || control * 20 > sample.len()) {
            return Ok(TextPreview { text: String::new(), truncated, binary: true });
        }
        String::from_utf8_lossy(body).into_owned()
    };
    Ok(TextPreview { text, truncated, binary: false })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pair(dir: &Path, from: &str, to: &str) -> RenamePair {
        RenamePair { path: dir.join(from).to_string_lossy().into_owned(), new_name: to.into() }
    }

    #[test]
    fn batch_rename_swaps_and_undoes() {
        let t = tempfile::tempdir().unwrap();
        let d = t.path();
        fs::write(d.join("a.txt"), "A").unwrap();
        fs::write(d.join("b.txt"), "B").unwrap();
        fs::write(d.join("c.txt"), "C").unwrap();
        // swap a<->b, rename c, keep nothing else around
        let undo = batch_rename(&[pair(d, "a.txt", "b.txt"), pair(d, "b.txt", "a.txt"), pair(d, "c.txt", "Photo 01.txt")]).unwrap();
        assert_eq!(fs::read_to_string(d.join("b.txt")).unwrap(), "A");
        assert_eq!(fs::read_to_string(d.join("a.txt")).unwrap(), "B");
        assert_eq!(fs::read_to_string(d.join("Photo 01.txt")).unwrap(), "C");
        assert_eq!(fs::read_dir(d).unwrap().count(), 3, "no temporary files left");
        // the returned pairs undo everything
        batch_rename(&undo).unwrap();
        assert_eq!(fs::read_to_string(d.join("a.txt")).unwrap(), "A");
        assert_eq!(fs::read_to_string(d.join("c.txt")).unwrap(), "C");
    }

    #[test]
    fn batch_rename_refuses_collisions_without_touching_anything() {
        let t = tempfile::tempdir().unwrap();
        let d = t.path();
        for n in ["a.txt", "b.txt", "keep.txt"] {
            fs::write(d.join(n), n).unwrap();
        }
        // two items to the same name
        assert!(batch_rename(&[pair(d, "a.txt", "x.txt"), pair(d, "b.txt", "X.txt")]).is_err());
        // onto an existing item outside the batch
        assert!(batch_rename(&[pair(d, "a.txt", "keep.txt")]).is_err());
        // invalid name
        assert!(batch_rename(&[pair(d, "a.txt", "bad:name.txt")]).is_err());
        for n in ["a.txt", "b.txt", "keep.txt"] {
            assert_eq!(fs::read_to_string(d.join(n)).unwrap(), n, "{n} untouched");
        }
        assert_eq!(fs::read_dir(d).unwrap().count(), 3);
    }

    #[test]
    fn previews_text() {
        let t = tempfile::tempdir().unwrap();
        fs::write(t.path().join("a.txt"), "héllo\nworld").unwrap();
        let p = text_preview(&t.path().join("a.txt"), 1024).unwrap();
        assert_eq!(p.text, "héllo\nworld");
        assert!(!p.binary && !p.truncated);
        let mut utf16 = vec![0xFF, 0xFE];
        utf16.extend("Привет".encode_utf16().flat_map(|u| u.to_le_bytes()));
        fs::write(t.path().join("u.txt"), utf16).unwrap();
        assert_eq!(text_preview(&t.path().join("u.txt"), 1024).unwrap().text, "Привет");
        fs::write(t.path().join("b.bin"), [0u8, 1, 2, 3, 0, 0]).unwrap();
        assert!(text_preview(&t.path().join("b.bin"), 1024).unwrap().binary);
        assert!(text_preview(&t.path().join("a.txt"), 3).unwrap().truncated);
    }

    #[test]
    fn create_and_rename() {
        let t = tempfile::tempdir().unwrap();
        let d = create_folder(t.path(), "New folder").unwrap();
        assert!(d.is_dir());
        assert!(create_folder(t.path(), "New folder").is_err());
        assert_eq!(unique_name(t.path(), "New folder").unwrap(), "New folder (2)");
        let f = create_file(t.path(), "note.txt").unwrap();
        assert!(create_file(t.path(), "note.txt").unwrap_err().kind == ErrorKind::AlreadyExists);
        assert_eq!(copy_name(t.path(), "note.txt").unwrap(), "note - Copy.txt");

        // rename must never overwrite
        let err = rename(&f, "New folder").unwrap_err();
        assert_eq!(err.kind, ErrorKind::AlreadyExists);
        let r = rename(&f, "Note.TXT").unwrap(); // case-only rename
        assert!(r.ends_with("Note.TXT"));
        assert!(crate::enumerate::read_dir_all(t.path()).unwrap().iter().any(|e| e.name == "Note.TXT"));
        assert!(rename(&r, "bad:name").is_err());
    }

    #[test]
    fn delete_tree_and_readonly() {
        let t = tempfile::tempdir().unwrap();
        let d = t.path().join("tree");
        fs::create_dir_all(d.join("a/b/c")).unwrap();
        fs::write(d.join("a/b/c/x.txt"), b"1").unwrap();
        let ro = t.path().join("ro.txt");
        fs::write(&ro, b"ro").unwrap();
        set_attributes(&ro, Some(true), None).unwrap();
        assert!(stat(&ro).unwrap().attrs & attr::READONLY != 0);
        delete_permanent(&[d.clone(), ro.clone()], None).unwrap();
        assert!(!d.exists() && !ro.exists());
    }

    #[test]
    fn delete_does_not_follow_junction() {
        let t = tempfile::tempdir().unwrap();
        let target = t.path().join("target");
        fs::create_dir(&target).unwrap();
        fs::write(target.join("keep.txt"), b"keep").unwrap();
        let link = t.path().join("link");
        let ok = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&link)
            .arg(&target)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if !ok {
            return; // junction creation unavailable in this environment
        }
        let listed = crate::enumerate::read_dir_all(t.path()).unwrap();
        assert_eq!(listed.iter().find(|e| e.name == "link").unwrap().link, LinkKind::Junction as u8);
        delete_permanent(&[link.clone()], None).unwrap();
        assert!(!link.exists());
        assert!(target.join("keep.txt").exists(), "junction target must survive");
    }

    #[test]
    fn sizes_and_hash() {
        let t = tempfile::tempdir().unwrap();
        fs::create_dir_all(t.path().join("x/y")).unwrap();
        fs::write(t.path().join("x/a"), vec![0u8; 1000]).unwrap();
        fs::write(t.path().join("x/y/b"), vec![0u8; 24]).unwrap();
        let cancel = AtomicBool::new(false);
        let s = folder_size(&t.path().join("x"), &cancel, |_| {}).unwrap();
        assert_eq!((s.bytes, s.files, s.dirs), (1024, 2, 1));
        fs::write(t.path().join("h"), b"abc").unwrap();
        assert_eq!(
            hash_sha256(&t.path().join("h"), &cancel).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
