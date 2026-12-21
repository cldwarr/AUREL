//! `thumb://` protocol: shell icons and thumbnails served to `<img>` tags.
//! URL: `http://thumb.localhost/?p=<path>&s=<px>&m=icon|thumb|best&d=0|1&v=<mtime>`

use crate::state::AppState;
use aurel_win::icons::{extract, icon_cache_key, ImageMode};
use percent_encoding::percent_decode_str;
use tauri::http::{header, Request, Response, StatusCode};
use tauri::{Manager, UriSchemeContext, UriSchemeResponder};

fn query_param<'a>(query: &'a str, key: &str) -> Option<std::borrow::Cow<'a, str>> {
    query
        .split('&')
        .find_map(|kv| kv.strip_prefix(key).and_then(|r| r.strip_prefix('=')))
        .map(|v| percent_decode_str(v).decode_utf8_lossy())
}

fn not_found() -> Response<Vec<u8>> {
    Response::builder().status(StatusCode::NOT_FOUND).body(Vec::new()).unwrap()
}

pub fn handle<R: tauri::Runtime>(ctx: UriSchemeContext<'_, R>, request: Request<Vec<u8>>, responder: UriSchemeResponder) {
    let state = ctx.app_handle().state::<AppState>();
    let query = request.uri().query().unwrap_or("").to_string();
    let Some(path) = query_param(&query, "p").map(|p| p.into_owned()) else {
        return responder.respond(not_found());
    };
    let size: u32 = query_param(&query, "s").and_then(|s| s.parse().ok()).unwrap_or(32);
    let is_dir = query_param(&query, "d").is_some_and(|d| d == "1");
    let mode = match query_param(&query, "m").as_deref() {
        Some("thumb") => ImageMode::Thumbnail,
        Some("best") => ImageMode::Best,
        _ => ImageMode::Icon,
    };
    let version = query_param(&query, "v").map(|v| v.into_owned()).unwrap_or_default();
    let key = match mode {
        ImageMode::Icon => icon_cache_key(&path, is_dir, size),
        _ => format!("t|{size}|{version}|{}", path.to_lowercase()),
    };
    let respond = move |data: &[u8]| {
        Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "image/png")
            .header(header::CACHE_CONTROL, "max-age=31536000, immutable")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(data.to_vec())
            .unwrap()
    };
    if let Some(hit) = state.images.get(&key) {
        return responder.respond(respond(&hit));
    }
    let cache = state.images.clone();
    // thumbnails of files with a known modification time are also kept on disk
    let disk = (!matches!(mode, ImageMode::Icon) && !version.is_empty() && version != "0").then(|| state.disk.clone());
    state.thumbs.spawn(move || {
        if let Some(png) = disk.as_ref().and_then(|d| d.get(&key)) {
            let data = cache.put(key, png);
            return responder.respond(respond(&data));
        }
        match extract(&path, size, mode) {
            Ok(png) => {
                if let Some(d) = &disk {
                    d.put(&key, &png);
                }
                let data = cache.put(key, png);
                responder.respond(respond(&data));
            }
            Err(_) => responder.respond(not_found()),
        }
    });
}
