//! AUREL transfer engine.
//!
//! * Copy is done with `CopyFileExW` (keeps alternate data streams, attributes and
//!   timestamps, uses the OS copy engine and SMB offload) into a `*.aurel-partial`
//!   temporary file that is renamed only after the copy completed — an interrupted
//!   copy never leaves a truncated file under the real name.
//! * Move on the same volume is an atomic rename; across volumes it is copy + delete,
//!   and the source is removed only after its copy succeeded.
//! * Nothing is overwritten without a `ConflictDecision` from the delegate.

mod control;
mod engine;
mod queue;

pub use control::Control;
pub use engine::{run, Conflict, ConflictChoice, ConflictDecision, Delegate, ErrorChoice, OpKind, Phase, Progress, Report, TransferRequest};
pub use queue::{JobId, JobInfo, JobState, TransferQueue};
