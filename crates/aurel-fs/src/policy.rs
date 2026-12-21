//! Protection policy for destructive operations on critical locations.

use crate::error::{ErrorKind, FsError, FsResult};
use crate::path::{display_string, is_within, same_path};
use std::path::{Path, PathBuf};

fn env_path(var: &str) -> Option<PathBuf> {
    std::env::var_os(var).map(PathBuf::from)
}

/// Locations whose *contents* are system-owned: deleting/moving inside needs explicit confirmation.
pub fn protected_trees() -> Vec<PathBuf> {
    ["SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"]
        .iter()
        .filter_map(|v| env_path(v))
        .collect()
}

/// Locations that must never be deleted / moved themselves.
pub fn protected_roots() -> Vec<PathBuf> {
    let mut v = protected_trees();
    for var in ["USERPROFILE", "ProgramData", "SystemDrive", "PUBLIC", "APPDATA", "LOCALAPPDATA"] {
        if let Some(p) = env_path(var) {
            v.push(p);
        }
    }
    if let Some(profile) = env_path("USERPROFILE") {
        if let Some(users) = profile.parent() {
            v.push(users.to_path_buf());
        }
    }
    v
}

fn is_drive_root(p: &Path) -> bool {
    let s = display_string(p);
    let s = s.trim_end_matches('\\');
    (s.len() == 2 && s.ends_with(':')) || p.parent().is_none()
}

/// Hard block: the item itself is a root the user must not destroy from a file manager.
pub fn check_destructive(p: &Path) -> FsResult<()> {
    if is_drive_root(p) || protected_roots().iter().any(|r| same_path(p, r)) {
        return Err(FsError::new(ErrorKind::Protected, "This location is protected and can't be deleted or moved.").with_path(p));
    }
    Ok(())
}

/// Soft warning: item lies inside a system tree. The UI asks for confirmation.
pub fn needs_confirmation(p: &Path) -> bool {
    protected_trees().iter().any(|r| is_within(p, r))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roots_are_blocked() {
        assert!(check_destructive(Path::new(r"C:\")).is_err());
        assert!(check_destructive(Path::new(r"C:")).is_err());
        if let Some(w) = env_path("SystemRoot") {
            assert!(check_destructive(&w).is_err());
            assert!(needs_confirmation(&w.join("System32\\drivers")));
        }
        if let Some(u) = env_path("USERPROFILE") {
            assert!(check_destructive(&u).is_err());
            assert!(check_destructive(&u.join("Documents\\some-file.txt")).is_ok());
        }
    }
}
