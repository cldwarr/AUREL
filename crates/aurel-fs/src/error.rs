use serde::Serialize;
use std::io;
use std::path::{Path, PathBuf};

/// Stable error categories shared by every AUREL engine and sent to the UI.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum ErrorKind {
    NotFound,
    PermissionDenied,
    AlreadyExists,
    InvalidName,
    Protected,
    Busy,
    Cancelled,
    NotADirectory,
    Unsupported,
    Io,
    Shell,
}

#[derive(Debug, thiserror::Error, Serialize)]
#[error("{message}")]
pub struct FsError {
    pub kind: ErrorKind,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<PathBuf>,
}

pub type FsResult<T> = Result<T, FsError>;

impl FsError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        Self { kind, message: message.into(), path: None }
    }

    pub fn with_path(mut self, path: impl AsRef<Path>) -> Self {
        self.path = Some(crate::path::display_path(path.as_ref()));
        self
    }

    pub fn cancelled() -> Self {
        Self::new(ErrorKind::Cancelled, "Operation cancelled")
    }

    pub fn io(err: io::Error, path: impl AsRef<Path>) -> Self {
        let kind = classify_io(&err);
        let message = match kind {
            ErrorKind::NotFound => "The item could not be found.".to_string(),
            ErrorKind::PermissionDenied => "You don't have permission to access this item.".to_string(),
            ErrorKind::AlreadyExists => "An item with this name already exists.".to_string(),
            ErrorKind::Busy => "The item is in use by another process.".to_string(),
            _ => err.to_string(),
        };
        Self::new(kind, message).with_path(path)
    }

    pub fn win32(code: u32, path: impl AsRef<Path>) -> Self {
        Self::io(io::Error::from_raw_os_error(code as i32), path)
    }
}

/// Maps OS errors (including raw Win32 codes) to stable kinds.
pub fn classify_io(err: &io::Error) -> ErrorKind {
    if let Some(code) = err.raw_os_error() {
        match code as u32 {
            2 | 3 | 15 | 53 | 67 | 161 => return ErrorKind::NotFound, // file/path/drive/network not found, bad pathname
            5 | 1314 => return ErrorKind::PermissionDenied,
            32 | 33 => return ErrorKind::Busy, // sharing / lock violation
            80 | 183 => return ErrorKind::AlreadyExists,
            123 | 206 => return ErrorKind::InvalidName,
            267 => return ErrorKind::NotADirectory,
            1223 => return ErrorKind::Cancelled,
            _ => {}
        }
    }
    match err.kind() {
        io::ErrorKind::NotFound => ErrorKind::NotFound,
        io::ErrorKind::PermissionDenied => ErrorKind::PermissionDenied,
        io::ErrorKind::AlreadyExists => ErrorKind::AlreadyExists,
        io::ErrorKind::InvalidInput | io::ErrorKind::InvalidFilename => ErrorKind::InvalidName,
        io::ErrorKind::NotADirectory => ErrorKind::NotADirectory,
        io::ErrorKind::Unsupported => ErrorKind::Unsupported,
        _ => ErrorKind::Io,
    }
}
