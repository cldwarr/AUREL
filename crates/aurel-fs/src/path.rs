//! Path normalization, long-path (`\\?\`) handling and filename validation.

use crate::error::{ErrorKind, FsError, FsResult};
use std::path::{Path, PathBuf};

const VERBATIM: &str = r"\\?\";
const VERBATIM_UNC: &str = r"\\?\UNC\";

/// Windows device names that cannot be used as a file name, with or without an extension.
const RESERVED: [&str; 30] = [
    "CON", "PRN", "AUX", "NUL", "COM0", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7",
    "COM8", "COM9", "LPT0", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
    "COM¹", "COM²", "COM³", "LPT¹", "LPT²", "LPT³",
];

/// Converts any absolute or relative path into a normalized, verbatim (`\\?\`) path so
/// that paths longer than `MAX_PATH` work with every Win32 call.
pub fn to_extended(path: &Path) -> FsResult<PathBuf> {
    let s = path.as_os_str().to_string_lossy();
    if s.starts_with(VERBATIM) {
        return Ok(path.to_path_buf());
    }
    if s.is_empty() {
        return Err(FsError::new(ErrorKind::InvalidName, "Empty path"));
    }
    let abs = std::path::absolute(path).map_err(|e| FsError::io(e, path))?;
    let abs_s = abs.to_string_lossy();
    if let Some(unc) = abs_s.strip_prefix(r"\\") {
        if unc.starts_with(r".\") {
            // Device namespace (\\.\PhysicalDrive0 …) is never used for browsing.
            return Err(FsError::new(ErrorKind::Unsupported, "Device paths are not supported").with_path(path));
        }
        return Ok(PathBuf::from(format!("{VERBATIM_UNC}{unc}")));
    }
    Ok(PathBuf::from(format!("{VERBATIM}{abs_s}")))
}

/// Strips the verbatim prefix for display / IPC.
pub fn display_path(path: &Path) -> PathBuf {
    let s = path.as_os_str().to_string_lossy();
    if let Some(rest) = s.strip_prefix(VERBATIM_UNC) {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = s.strip_prefix(VERBATIM) {
        return PathBuf::from(rest);
    }
    path.to_path_buf()
}

pub fn display_string(path: &Path) -> String {
    display_path(path).to_string_lossy().into_owned()
}

/// Validates a single path component that the user typed (rename / new folder / new file).
pub fn validate_name(name: &str) -> FsResult<()> {
    let invalid = |msg: &str| Err(FsError::new(ErrorKind::InvalidName, msg));
    if name.is_empty() || name.trim().is_empty() {
        return invalid("A file name can't be empty.");
    }
    if name == "." || name == ".." {
        return invalid("This name is reserved.");
    }
    if name.encode_utf16().count() > 255 {
        return invalid("The name is too long (maximum 255 characters).");
    }
    if let Some(c) = name.chars().find(|c| matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') || (*c as u32) < 32) {
        let shown = if (c as u32) < 32 { "control characters".to_string() } else { format!("“{c}”") };
        return Err(FsError::new(
            ErrorKind::InvalidName,
            format!("A file name can't contain {shown}. Characters < > : \" / \\ | ? * are not allowed."),
        ));
    }
    if name.ends_with('.') || name.ends_with(' ') {
        return invalid("A file name can't end with a space or a period.");
    }
    let stem = name.split('.').next().unwrap_or(name).trim_end();
    if RESERVED.iter().any(|r| r.eq_ignore_ascii_case(stem)) {
        return Err(FsError::new(ErrorKind::InvalidName, format!("“{stem}” is a reserved device name.")));
    }
    Ok(())
}

/// Joins a validated child name onto a parent. Because the name may not contain separators
/// or be `..`, the result is always a direct child of `parent` (no path traversal).
pub fn join_child(parent: &Path, name: &str) -> FsResult<PathBuf> {
    validate_name(name)?;
    Ok(parent.join(name))
}

/// Splits `report.final.pdf` into (`report.final`, `.pdf`). Dot-files keep their name as stem.
pub fn split_ext(name: &str) -> (&str, &str) {
    match name.rfind('.') {
        Some(0) | None => (name, ""),
        Some(i) => (&name[..i], &name[i..]),
    }
}

/// Returns true when `child` is `ancestor` or lies inside it (case-insensitive, normalized).
pub fn is_within(child: &Path, ancestor: &Path) -> bool {
    let c = normalize_for_compare(child);
    let a = normalize_for_compare(ancestor);
    c == a || (c.starts_with(&a) && c.as_bytes().get(a.len()) == Some(&b'\\')) || (a.ends_with('\\') && c.starts_with(&a))
}

pub fn same_path(a: &Path, b: &Path) -> bool {
    normalize_for_compare(a) == normalize_for_compare(b)
}

fn normalize_for_compare(p: &Path) -> String {
    let d = display_string(p).replace('/', "\\");
    let abs = std::path::absolute(&d).map(|p| p.to_string_lossy().into_owned()).unwrap_or(d);
    let mut s = abs.to_lowercase();
    while s.len() > 3 && s.ends_with('\\') {
        s.pop();
    }
    s
}

/// Volume root of a path (`C:\`, `\\server\share\`), used to decide rename-vs-copy for moves.
pub fn volume_root(path: &Path) -> String {
    let s = display_string(path);
    if let Some(rest) = s.strip_prefix(r"\\") {
        let mut parts = rest.splitn(3, '\\');
        let server = parts.next().unwrap_or_default();
        let share = parts.next().unwrap_or_default();
        return format!(r"\\{server}\{share}\").to_lowercase();
    }
    s.chars().take(3).collect::<String>().to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extended_roundtrip() {
        let p = to_extended(Path::new(r"C:\Users\..\Windows")).unwrap();
        assert_eq!(p, PathBuf::from(r"\\?\C:\Windows"));
        assert_eq!(display_path(&p), PathBuf::from(r"C:\Windows"));
        let unc = to_extended(Path::new(r"\\server\share\dir")).unwrap();
        assert_eq!(unc, PathBuf::from(r"\\?\UNC\server\share\dir"));
        assert_eq!(display_path(&unc), PathBuf::from(r"\\server\share\dir"));
    }

    #[test]
    fn names() {
        assert!(validate_name("Report 2024.pdf").is_ok());
        assert!(validate_name("Привет мир 📁").is_ok());
        assert!(validate_name(".gitignore").is_ok());
        for bad in ["", "  ", ".", "..", "a/b", r"a\b", "a:b", "x?", "con", "CON.txt", "lpt1.log", "name.", "name ", "a\u{1}b"] {
            assert!(validate_name(bad).is_err(), "{bad:?} should be rejected");
        }
        assert!(validate_name(&"a".repeat(256)).is_err());
        assert!(validate_name("console").is_ok());
    }

    #[test]
    fn traversal_blocked() {
        assert!(join_child(Path::new(r"C:\x"), "..").is_err());
        assert!(join_child(Path::new(r"C:\x"), r"..\..\Windows").is_err());
        assert_eq!(join_child(Path::new(r"C:\x"), "y").unwrap(), PathBuf::from(r"C:\x\y"));
    }

    #[test]
    fn ext_split() {
        assert_eq!(split_ext("a.tar.gz"), ("a.tar", ".gz"));
        assert_eq!(split_ext(".env"), (".env", ""));
        assert_eq!(split_ext("README"), ("README", ""));
    }

    #[test]
    fn within() {
        assert!(is_within(Path::new(r"C:\A\b\c"), Path::new(r"c:\a")));
        assert!(is_within(Path::new(r"C:\A"), Path::new(r"C:\a\")));
        assert!(!is_within(Path::new(r"C:\AB"), Path::new(r"C:\A")));
        assert!(is_within(Path::new(r"C:\x"), Path::new(r"C:\")));
        assert_eq!(volume_root(Path::new(r"\\Srv\Share\dir\f")), r"\\srv\share\");
        assert_eq!(volume_root(Path::new(r"D:\dir")), r"d:\");
    }
}
