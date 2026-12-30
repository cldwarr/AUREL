//! Thin Tauri host: adapts the AUREL engines (`aurel-fs`, `aurel-transfer`, `aurel-win`)
//! to IPC commands, events and the `thumb://` protocol. No business logic lives here.

mod commands;
mod diskcache;
mod state;
mod thumbs;
mod watch;

use state::{AppState, Pending};
use std::sync::Arc;
use tauri::{Emitter, Manager};

pub fn run() {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_env("AUREL_LOG").unwrap_or_else(|_| "info".into()))
        .init();

    let args: Vec<String> = std::env::args().collect();
    // used by the uninstaller: give folders back to Explorer, then quit
    if args.iter().any(|a| a == "--unregister-shell") {
        aurel_win::integration::unset_default_manager();
        return;
    }
    let cwd = std::env::current_dir().unwrap_or_default();
    commands::window::set_startup_paths(commands::window::paths_from_args(&args, &cwd));

    tauri::Builder::default()
        // must be the first plugin: a second launch forwards its paths here and exits
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| commands::window::second_instance(app, args, cwd)))
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .register_asynchronous_uri_scheme_protocol("thumb", thumbs::handle)
        .setup(|app| {
            // a drive plugged in, mounted or ejected shows up in the sidebar by itself
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let mut seen = aurel_win::places::drive_letters();
                loop {
                    std::thread::sleep(std::time::Duration::from_secs(2));
                    let now = aurel_win::places::drive_letters();
                    if now != seen {
                        seen = now;
                        let _ = handle.emit("drives-changed", ());
                    }
                }
            });
            aurel_win::com::init_sta(); // no-op if OLE is already initialized on the UI thread
            let disk = Arc::new(diskcache::DiskCache::new(app.path().app_cache_dir().ok().map(|d| d.join("thumbs")), 512 * 1024 * 1024));
            disk.start();
            app.manage(AppState {
                shell: aurel_win::com::StaPool::new("aurel-shell", 2),
                thumbs: Arc::new(aurel_win::com::StaPool::new("aurel-thumb", 4)),
                images: Arc::new(aurel_win::icons::ImageCache::new(96 * 1024 * 1024)),
                disk,
                transfers: aurel_transfer::TransferQueue::new(),
                pending: Arc::new(Pending::default()),
                jobs: Default::default(),
                watchers: watch::Watchers::new(app.handle().clone()),
                window_seq: Default::default(),
                index: aurel_index::Index::new(app.path().app_cache_dir().ok().map(|d| d.join("index").join("names.bin"))),
                shell_search: Arc::new(aurel_win::com::StaPool::new("aurel-wsearch", 1)),
            });
            if let Some(w) = app.get_webview_window("main") {
                commands::window::prepare_window(&w);
            }
            tracing::info!("AUREL started");
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Focused(true) = event {
                commands::window::note_focus(window.label());
            }
            if let tauri::WindowEvent::Destroyed = event {
                if let Ok(h) = window.hwnd() {
                    aurel_win::preview::destroy(aurel_win::hwnd_from_raw(h.0 as isize));
                }
                let state = window.app_handle().state::<AppState>();
                state.watchers.unwatch_window(window.label());
                if window.label() == "main" {
                    // another window keeps the session from now on
                    let _ = window.app_handle().emit("main-closed", ());
                }
                if window.app_handle().webview_windows().is_empty() {
                    state.transfers.cancel_all();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::fs::list_dir,
            commands::window::startup_paths,
            commands::window::default_manager_status,
            commands::window::set_default_manager,
            commands::window::set_menu_theme,
            commands::fs::list_subdirs,
            commands::fs::stat,
            commands::fs::details,
            commands::fs::resolve_path,
            commands::fs::create_folder,
            commands::fs::create_file,
            commands::fs::rename,
            commands::fs::batch_rename,
            commands::fs::delete_permanent,
            commands::fs::set_attributes,
            commands::fs::needs_confirmation,
            commands::fs::preview_text,
            commands::fs::folder_size,
            commands::fs::hash_file,
            commands::fs::cancel_job,
            commands::fs::stat_many,
            commands::fs::find_duplicates,
            commands::namespace::net_shares,
            commands::namespace::network_computers,
            commands::namespace::shell_devices,
            commands::namespace::shell_list,
            commands::namespace::shell_info,
            commands::namespace::shell_parent,
            commands::namespace::shell_transfer,
            commands::namespace::shell_delete,
            commands::namespace::shell_new_folder,
            commands::namespace::shell_open_copy,
            commands::ntfs::file_security,
            commands::ntfs::ntfs_info,
            commands::ntfs::read_stream,
            commands::ntfs::unblock_file,
            commands::ntfs::create_hard_link,
            commands::fs::watch_dir,
            commands::fs::unwatch_dir,
            commands::search::everything_status,
            commands::search::everything_start,
            commands::search::everything_search,
            commands::search::everything_folder_sizes,
            commands::search::everything_folder_size,
            commands::search::index_configure,
            commands::search::index_status,
            commands::search::index_rescan,
            commands::search::index_search,
            commands::search::content_search,
            commands::search::windows_search,
            commands::search::folder_search,
            commands::shell::known_folders,
            commands::shell::drives,
            commands::shell::appearance,
            commands::shell::recycle,
            commands::shell::recycle_list,
            commands::shell::recycle_restore,
            commands::shell::recycle_purge,
            commands::shell::recycle_empty,
            commands::shell::recycle_info,
            commands::shell::clipboard_set,
            commands::shell::clipboard_get,
            commands::shell::clipboard_paste_virtual,
            commands::shell::clipboard_clear_cut,
            commands::shell::clipboard_text,
            commands::shell::open_path,
            commands::shell::open_url,
            commands::shell::recent_items,
            commands::shell::open_with,
            commands::shell::run_as_admin,
            commands::shell::open_in_explorer,
            commands::shell::properties,
            commands::shell::properties_multi,
            commands::shell::read_link,
            commands::shell::elevated_op,
            commands::shell::shell_menu,
            commands::shell::share,
            commands::shell::eject,
            commands::shell::start_drag,
            commands::shell::key_state,
            commands::transfer::transfer_start,
            commands::transfer::transfer_answer,
            commands::transfer::transfer_pause,
            commands::transfer::transfer_resume,
            commands::transfer::transfer_cancel,
            commands::transfer::transfer_list,
            commands::window::new_window,
            commands::window::tab_ghost_show,
            commands::window::tab_ghost_hide,
            commands::window::tab_drag_over,
            commands::window::app_ready,
            commands::window::set_backdrop,
            commands::window::set_global_key,
            commands::window::thumb_cache_size,
            commands::window::thumb_cache_clear,
            commands::preview::preview_handler,
            commands::preview::preview_show,
            commands::preview::preview_place,
            commands::preview::preview_hide,
            commands::archive::archive_extract,
            commands::archive::archive_copy_out,
            commands::archive::archive_create,
            commands::archive::archive_open_copy,
        ])
        .run(tauri::generate_context!())
        .expect("error while running AUREL");
}
