# AUREL

A fast, native file manager for Windows: a replacement for Explorer, built with Rust + Tauri 2 + React.

- Real file operations: a queued copy/move engine with conflict resolution, the real Recycle Bin and clipboard, and the shell context menu
- Icons, List, Details, Columns and Gallery views, all virtualized (100k+ items)
- Tabs, dual pane, preview pane, Quick Look
- Instant search and folder sizes through [Everything](https://www.voidtools.com/) (optional)

## Run

```sh
npm install
npx tauri dev            # development
npx tauri build --no-bundle   # release build → target/release/aurel.exe
cargo test --workspace   # Rust tests
```

Requires Windows 10/11, Rust (stable, MSVC), Node 20+ and WebView2.

See [DEVELOPMENT.md](DEVELOPMENT.md) for status, what is verified and what is outstanding, and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design.
