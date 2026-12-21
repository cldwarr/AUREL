//! Icons and thumbnails from the Windows Shell (`IShellItemImageFactory`), encoded as PNG.
//! Uses the same providers as Explorer, so every installed thumbnail handler works
//! (images, video, PDF, Office, PSD …).

use aurel_fs::{ErrorKind, FsError, FsResult};
use parking_lot::Mutex;
use std::collections::{HashMap, VecDeque};
use std::sync::Arc;
use windows::core::HSTRING;
use windows::Win32::Foundation::SIZE;
use windows::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DIB_RGB_COLORS, HBITMAP, HGDIOBJ,
};
use windows::Win32::UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF, SIIGBF_BIGGERSIZEOK, SIIGBF_ICONONLY, SIIGBF_RESIZETOFIT, SIIGBF_THUMBNAILONLY};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ImageMode {
    /// The file's icon (what Explorer shows in list views).
    Icon,
    /// A real thumbnail only; fails if the file type has no thumbnail provider.
    Thumbnail,
    /// Thumbnail when available, icon otherwise.
    Best,
}

fn hbitmap_to_rgba(hbmp: HBITMAP) -> Option<(u32, u32, Vec<u8>)> {
    unsafe {
        let mut bm = BITMAP::default();
        if GetObjectW(HGDIOBJ(hbmp.0), std::mem::size_of::<BITMAP>() as i32, Some(&mut bm as *mut _ as *mut _)) == 0 {
            return None;
        }
        let (w, h) = (bm.bmWidth, bm.bmHeight.abs());
        let mut info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h, // top-down
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut buf = vec![0u8; (w * h * 4) as usize];
        let dc = GetDC(None);
        let lines = GetDIBits(dc, hbmp, 0, h as u32, Some(buf.as_mut_ptr() as *mut _), &mut info, DIB_RGB_COLORS);
        ReleaseDC(None, dc);
        if lines == 0 {
            return None;
        }
        // BGRA (premultiplied) -> RGBA (straight). Bitmaps without alpha report 0 everywhere.
        let has_alpha = buf.chunks_exact(4).any(|p| p[3] != 0);
        for px in buf.chunks_exact_mut(4) {
            px.swap(0, 2);
            if !has_alpha {
                px[3] = 255;
            } else if px[3] != 0 && px[3] != 255 {
                let a = px[3] as u32;
                for c in &mut px[..3] {
                    *c = ((*c as u32 * 255 + a / 2) / a).min(255) as u8;
                }
            }
        }
        Some((w as u32, h as u32, buf))
    }
}

fn encode_png(w: u32, h: u32, rgba: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(rgba.len() / 3);
    {
        let mut enc = png::Encoder::new(&mut out, w, h);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(png::Compression::Fast);
        let mut writer = enc.write_header().ok()?;
        writer.write_image_data(rgba).ok()?;
    }
    Some(out)
}

/// Extracts an image for `path` at `size` px (square bounding box). Must run on an STA thread.
pub fn extract(path: &str, size: u32, mode: ImageMode) -> FsResult<Vec<u8>> {
    unsafe {
        let factory: IShellItemImageFactory = SHCreateItemFromParsingName(&HSTRING::from(path), None)
            .map_err(|e| FsError::new(ErrorKind::NotFound, e.message()).with_path(path))?;
        let flags = match mode {
            ImageMode::Icon => SIIGBF_ICONONLY.0,
            ImageMode::Thumbnail => SIIGBF_THUMBNAILONLY.0 | SIIGBF_BIGGERSIZEOK.0,
            ImageMode::Best => SIIGBF_RESIZETOFIT.0 | SIIGBF_BIGGERSIZEOK.0,
        };
        let s = size.clamp(16, 1024) as i32;
        let hbmp = factory
            .GetImage(SIZE { cx: s, cy: s }, SIIGBF(flags))
            .map_err(|e| FsError::new(ErrorKind::Unsupported, e.message()).with_path(path))?;
        let res = hbitmap_to_rgba(hbmp);
        let _ = DeleteObject(HGDIOBJ(hbmp.0));
        let (w, h, rgba) = res.ok_or_else(|| FsError::new(ErrorKind::Io, "Bitmap conversion failed"))?;
        encode_png(w, h, &rgba).ok_or_else(|| FsError::new(ErrorKind::Io, "PNG encoding failed"))
    }
}

/// Extensions whose icon is per-file (embedded resources / custom icons): never share by extension.
fn icon_is_per_file(ext: &str) -> bool {
    matches!(ext, "exe" | "lnk" | "ico" | "url" | "cur" | "ani" | "msc" | "appref-ms" | "scr" | "cpl" | "")
}

/// Cache key for an icon request: generic file types share one icon per extension.
pub fn icon_cache_key(path: &str, is_dir: bool, size: u32) -> String {
    if is_dir {
        // folders may have a desktop.ini custom icon; key by path
        return format!("d|{size}|{}", path.to_lowercase());
    }
    let ext = std::path::Path::new(path).extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
    if icon_is_per_file(&ext) {
        format!("f|{size}|{}", path.to_lowercase())
    } else {
        format!("e|{size}|{ext}")
    }
}

/// Byte-bounded LRU cache for encoded images.
pub struct ImageCache {
    inner: Mutex<(HashMap<String, Arc<Vec<u8>>>, VecDeque<String>, usize)>,
    cap: usize,
}

impl ImageCache {
    pub fn new(cap_bytes: usize) -> Self {
        Self { inner: Mutex::new((HashMap::new(), VecDeque::new(), 0)), cap: cap_bytes }
    }
    pub fn get(&self, key: &str) -> Option<Arc<Vec<u8>>> {
        self.inner.lock().0.get(key).cloned()
    }
    pub fn put(&self, key: String, data: Vec<u8>) -> Arc<Vec<u8>> {
        let data = Arc::new(data);
        let mut g = self.inner.lock();
        let (map, order, used) = &mut *g;
        if let Some(old) = map.insert(key.clone(), data.clone()) {
            *used -= old.len();
        } else {
            order.push_back(key);
        }
        *used += data.len();
        while *used > self.cap {
            let Some(k) = order.pop_front() else { break };
            if let Some(v) = map.remove(&k) {
                *used -= v.len();
            }
        }
        data
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "needs an interactive Windows desktop (shell, Recycle Bin, DWM); run locally with --include-ignored"]
    fn extracts_icon_png() {
        crate::com::init_sta();
        let windir = std::env::var("SystemRoot").unwrap();
        let png = extract(&format!(r"{windir}\notepad.exe"), 32, ImageMode::Icon).unwrap();
        assert_eq!(&png[1..4], b"PNG");
        let folder = extract(&windir, 64, ImageMode::Best).unwrap();
        assert!(folder.len() > 100);
    }

    #[test]
    fn cache_evicts() {
        let c = ImageCache::new(10);
        c.put("a".into(), vec![0; 6]);
        c.put("b".into(), vec![0; 6]);
        assert!(c.get("a").is_none());
        assert!(c.get("b").is_some());
        assert_eq!(icon_cache_key(r"C:\x\a.TXT", false, 32), "e|32|txt");
        assert!(icon_cache_key(r"C:\x\app.exe", false, 32).starts_with("f|"));
    }
}
