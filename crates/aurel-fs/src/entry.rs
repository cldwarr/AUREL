use serde::Serialize;

pub mod attr {
    pub const READONLY: u32 = 0x1;
    pub const HIDDEN: u32 = 0x2;
    pub const SYSTEM: u32 = 0x4;
    pub const DIRECTORY: u32 = 0x10;
    pub const ARCHIVE: u32 = 0x20;
    pub const TEMPORARY: u32 = 0x100;
    pub const SPARSE: u32 = 0x200;
    pub const REPARSE_POINT: u32 = 0x400;
    pub const COMPRESSED: u32 = 0x800;
    pub const OFFLINE: u32 = 0x1000;
    pub const ENCRYPTED: u32 = 0x4000;
    pub const PINNED: u32 = 0x80000;
    pub const UNPINNED: u32 = 0x100000;
    pub const RECALL_ON_OPEN: u32 = 0x40000;
    pub const RECALL_ON_DATA_ACCESS: u32 = 0x400000;
}

pub mod reparse {
    pub const MOUNT_POINT: u32 = 0xA000_0003;
    pub const SYMLINK: u32 = 0xA000_000C;
    pub const APPEXECLINK: u32 = 0x8000_001B;
}

/// What a reparse point means for navigation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[repr(u8)]
pub enum LinkKind {
    None = 0,
    Symlink = 1,
    Junction = 2,
    AppExecLink = 3,
}

impl LinkKind {
    pub fn from_tag(attrs: u32, tag: u32) -> Self {
        if attrs & attr::REPARSE_POINT == 0 {
            return LinkKind::None;
        }
        match tag {
            reparse::SYMLINK => LinkKind::Symlink,
            reparse::MOUNT_POINT => LinkKind::Junction,
            reparse::APPEXECLINK => LinkKind::AppExecLink,
            _ => LinkKind::None, // cloud placeholders, dedup, WCI … behave as regular items
        }
    }
    pub fn is_link(self) -> bool {
        !matches!(self, LinkKind::None)
    }
}

/// A directory entry. Field names are single letters because 100 000+ of them travel over IPC.
/// The full path is never sent: the UI joins it with the listed directory.
#[derive(Debug, Clone, Serialize)]
pub struct Entry {
    /// File name (Unicode).
    #[serde(rename = "n")]
    pub name: String,
    /// Is a directory (including directory symlinks / junctions).
    #[serde(rename = "d")]
    pub is_dir: bool,
    /// Size in bytes (0 for directories).
    #[serde(rename = "s")]
    pub size: u64,
    /// Last write time, Unix epoch milliseconds.
    #[serde(rename = "m")]
    pub modified: i64,
    /// Creation time, Unix epoch milliseconds.
    #[serde(rename = "c")]
    pub created: i64,
    /// Raw Win32 file attributes.
    #[serde(rename = "a")]
    pub attrs: u32,
    /// Link kind (0 = none, 1 = symlink, 2 = junction, 3 = app exec link).
    #[serde(rename = "l")]
    pub link: u8,
}

impl Entry {
    pub fn is_hidden(&self) -> bool {
        self.attrs & attr::HIDDEN != 0
    }
    pub fn is_system(&self) -> bool {
        self.attrs & attr::SYSTEM != 0
    }
}

/// 100-ns intervals between 1601-01-01 and 1970-01-01.
const EPOCH_DIFF: i64 = 116_444_736_000_000_000;

pub fn filetime_to_unix_ms(ft: u64) -> i64 {
    if ft == 0 {
        return 0;
    }
    (ft as i64 - EPOCH_DIFF) / 10_000
}
