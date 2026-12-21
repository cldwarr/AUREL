//! AUREL filesystem engine.
//!
//! Pure Rust (plus a few Win32 calls) and independent from the UI, so everything here
//! is unit-tested with `cargo test -p aurel-fs`.

pub mod entry;
pub mod dupes;
pub mod enumerate;
pub mod error;
pub mod ops;
pub mod path;
pub mod policy;

pub use entry::{Entry, LinkKind};
pub use error::{ErrorKind, FsError, FsResult};
