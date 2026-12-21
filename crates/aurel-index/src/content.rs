//! Search inside files: plain text in any common encoding (UTF-8, UTF-16 with BOM, ANSI as
//! Latin-1), and the text of Office Open XML / OpenDocument files (docx, xlsx, pptx, odt …).
//! Runs on several threads and stops at a time limit, a result limit or on cancel.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::{Duration, Instant};

/// Files larger than this are not read.
pub const MAX_FILE: u64 = 64 * 1024 * 1024;

const OFFICE: &[&str] = &["docx", "docm", "xlsx", "xlsm", "pptx", "pptm", "odt", "ods", "odp"];
/// Clearly binary formats: never opened.
const BINARY: &[&str] = &[
    "exe", "dll", "sys", "msi", "zip", "7z", "rar", "gz", "tgz", "xz", "bz2", "iso", "img", "vhd", "vhdx", "jpg", "jpeg", "png", "gif", "bmp", "webp", "heic", "tif", "tiff", "ico", "psd", "raw", "cr2", "nef", "mp3", "flac", "wav", "ogg", "m4a", "aac",
    "wma", "mp4", "mkv", "avi", "mov", "wmv", "webm", "m4v", "pdf", "doc", "xls", "ppt", "pst", "ost", "db", "sqlite", "lib", "obj", "o", "a", "pdb", "rlib", "rmeta", "class", "jar", "pyc", "woff", "woff2", "ttf", "otf", "cab", "pak", "bin", "dat",
];

pub fn searchable(name_lower: &str, size: u64) -> bool {
    if size == 0 || size > MAX_FILE {
        return false;
    }
    let ext = name_lower.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
    !BINARY.contains(&ext)
}

/// Lower-cased text of a file, or None when it is binary / unreadable.
pub fn text_of(path: &Path) -> Option<String> {
    let ext = path.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).unwrap_or_default();
    if OFFICE.contains(&ext.as_str()) {
        return office_text(path, &ext);
    }
    let mut f = std::fs::File::open(path).ok()?;
    let mut buf = Vec::new();
    f.by_ref().take(MAX_FILE).read_to_end(&mut buf).ok()?;
    decode(&buf)
}

fn decode(buf: &[u8]) -> Option<String> {
    if buf.starts_with(&[0xFF, 0xFE]) || buf.starts_with(&[0xFE, 0xFF]) {
        let le = buf[0] == 0xFF;
        let units: Vec<u16> = buf[2..].chunks_exact(2).map(|c| if le { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) }).collect();
        return Some(String::from_utf16_lossy(&units).to_lowercase());
    }
    let body = buf.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(buf);
    // NUL bytes in the first 8 KB: a binary file
    if body[..body.len().min(8192)].contains(&0) {
        return None;
    }
    Some(match std::str::from_utf8(body) {
        Ok(s) => s.to_lowercase(),
        // not UTF-8: Windows-1252 / Latin-1 is the common case for old text files
        Err(_) => body.iter().map(|&b| b as char).collect::<String>().to_lowercase(),
    })
}

/// Text runs of the XML parts that hold the document text.
fn office_text(path: &Path, ext: &str) -> Option<String> {
    let file = std::fs::File::open(path).ok()?;
    let mut zip = zip::ZipArchive::new(std::io::BufReader::new(file)).ok()?;
    let wanted = |name: &str| -> bool { match ext {
        "docx" | "docm" => name == "word/document.xml" || name.starts_with("word/header") || name.starts_with("word/footer") || name == "word/footnotes.xml",
        "xlsx" | "xlsm" => name == "xl/sharedStrings.xml" || (name.starts_with("xl/worksheets/sheet") && name.ends_with(".xml")),
        "pptx" | "pptm" => name.starts_with("ppt/slides/slide") && name.ends_with(".xml"),
        _ => name == "content.xml",
    } };
    let mut names = Vec::new();
    for i in 0..zip.len() {
        if let Ok(f) = zip.by_index_raw(i) {
            let n = String::from_utf8_lossy(f.name_raw()).into_owned();
            if wanted(&n) {
                names.push(i);
            }
        }
    }
    let mut out = String::new();
    for i in names {
        let Ok(entry) = zip.by_index(i) else { continue };
        if entry.size() > 4 * MAX_FILE {
            continue;
        }
        let mut xml = String::new();
        if entry.take(4 * MAX_FILE).read_to_string(&mut xml).is_err() {
            continue;
        }
        strip_tags(&xml, &mut out);
        out.push('\n');
    }
    Some(out.to_lowercase())
}

/// Keeps the text between tags, decoding the five XML entities; paragraph ends become spaces.
fn strip_tags(xml: &str, out: &mut String) {
    let mut in_tag = false;
    let mut chars = xml.char_indices().peekable();
    while let Some((i, c)) = chars.next() {
        match c {
            '<' => {
                in_tag = true;
                let rest = &xml[i..];
                if rest.starts_with("</w:p>") || rest.starts_with("</a:p>") || rest.starts_with("</text:p>") || rest.starts_with("<w:tab") || rest.starts_with("</si>") {
                    out.push(' ');
                }
            }
            '>' => in_tag = false,
            '&' if !in_tag => {
                let rest = &xml[i..];
                let (rep, len) = if rest.starts_with("&amp;") {
                    ('&', 5)
                } else if rest.starts_with("&lt;") {
                    ('<', 4)
                } else if rest.starts_with("&gt;") {
                    ('>', 4)
                } else if rest.starts_with("&quot;") {
                    ('"', 6)
                } else if rest.starts_with("&apos;") {
                    ('\'', 6)
                } else {
                    ('&', 1)
                };
                out.push(rep);
                for _ in 1..len {
                    chars.next();
                }
            }
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
}

/// All words must occur in the file (case-insensitive).
pub fn file_matches(path: &Path, needles: &[String]) -> bool {
    match text_of(path) {
        Some(t) => needles.iter().all(|n| t.contains(n.as_str())),
        None => false,
    }
}

pub struct ContentOutcome {
    pub matches: Vec<PathBuf>,
    /// Files actually read.
    pub scanned: usize,
    /// Stopped early (time limit or result limit): there may be more.
    pub incomplete: bool,
}

/// Reads `candidates` on several threads.
pub fn search_files(candidates: &[PathBuf], text: &str, max: usize, limit: Duration, cancel: &AtomicBool) -> ContentOutcome {
    let needles: Vec<String> = crate::query::words(text).into_iter().map(|w| w.to_lowercase()).collect();
    if needles.is_empty() {
        return ContentOutcome { matches: vec![], scanned: 0, incomplete: false };
    }
    let deadline = Instant::now() + limit;
    let next = AtomicUsize::new(0);
    let scanned = AtomicUsize::new(0);
    let stop = AtomicBool::new(false);
    let found = parking_lot::Mutex::new(Vec::new());
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 8);
    std::thread::scope(|s| {
        for _ in 0..threads {
            s.spawn(|| loop {
                if stop.load(Ordering::Relaxed) || cancel.load(Ordering::Relaxed) || Instant::now() > deadline {
                    stop.store(true, Ordering::Relaxed);
                    return;
                }
                let i = next.fetch_add(1, Ordering::Relaxed);
                let Some(p) = candidates.get(i) else { return };
                scanned.fetch_add(1, Ordering::Relaxed);
                if file_matches(p, &needles) {
                    let mut f = found.lock();
                    f.push((i, p.clone()));
                    if f.len() >= max {
                        stop.store(true, Ordering::Relaxed);
                    }
                }
            });
        }
    });
    let mut matches = found.into_inner();
    matches.sort_by_key(|(i, _)| *i);
    let scanned = scanned.into_inner();
    ContentOutcome { incomplete: scanned < candidates.len(), matches: matches.into_iter().map(|(_, p)| p).collect(), scanned }
}
