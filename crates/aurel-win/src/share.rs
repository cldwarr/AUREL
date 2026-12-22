//! The Windows share sheet (nearby devices, mail, apps) for files.

use aurel_fs::{ErrorKind, FsError, FsResult};
use std::cell::RefCell;
use std::path::PathBuf;
use windows::core::{AgileReference, Interface, Ref, HSTRING};
use windows::ApplicationModel::DataTransfer::{DataRequestedEventArgs, DataTransferManager};
use windows_collections::IIterable;
use windows::Foundation::TypedEventHandler;
use windows::Storage::{IStorageItem, StorageFile};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Shell::IDataTransferManagerInterop;

fn err(e: windows::core::Error) -> FsError {
    FsError::new(ErrorKind::Shell, e.message())
}

/// Files ready to be shared. Made off the UI thread: opening them waits for the system.
pub struct ShareFiles(Vec<AgileReference<IStorageItem>>);

pub fn prepare(paths: &[PathBuf]) -> FsResult<ShareFiles> {
    let mut out = Vec::with_capacity(paths.len());
    for p in paths {
        let name = HSTRING::from(aurel_fs::path::display_string(p).as_str());
        let file = StorageFile::GetFileFromPathAsync(&name).and_then(|op| op.get()).map_err(|e| err(e).with_path(p))?;
        out.push(file.cast::<IStorageItem>().and_then(|item| AgileReference::new(&item)).map_err(err)?);
    }
    Ok(ShareFiles(out))
}

thread_local! {
    /// The last request's handler: taken off before the next one, or both would answer.
    static LAST: RefCell<Option<(DataTransferManager, i64)>> = const { RefCell::new(None) };
}

/// Opens the share sheet over `hwnd`. Must run on the window's UI thread.
pub fn show(hwnd: HWND, files: ShareFiles, title: &str) -> FsResult<()> {
    if files.0.is_empty() {
        return Ok(());
    }
    let title = HSTRING::from(title);
    let interop = windows::core::factory::<DataTransferManager, IDataTransferManagerInterop>().map_err(err)?;
    let manager: DataTransferManager = unsafe { interop.GetForWindow(hwnd) }.map_err(err)?;
    if let Some((old, token)) = LAST.take() {
        let _ = old.RemoveDataRequested(token);
    }
    let handler = TypedEventHandler::new(move |_: Ref<DataTransferManager>, args: Ref<DataRequestedEventArgs>| {
        let data = args.ok()?.Request()?.Data()?;
        data.Properties()?.SetTitle(&title)?;
        let items = files.0.iter().map(|f| f.resolve().map(Some)).collect::<Result<Vec<_>, _>>()?;
        data.SetStorageItemsReadOnly(&IIterable::<IStorageItem>::from(items))
    });
    let token = manager.DataRequested(&handler).map_err(err)?;
    LAST.set(Some((manager, token)));
    unsafe { interop.ShowShareUIForWindow(hwnd) }.map_err(err)
}
