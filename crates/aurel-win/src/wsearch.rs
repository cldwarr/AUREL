//! Windows Search (the system indexer), queried in its SQL dialect through the OLE DB provider
//! (`Search.CollatorDSO`, driven via ADO late binding). Used only for locations the indexer
//! covers (checked with the crawl-scope manager), so it never falls back to an unindexed crawl.
//! Must run on an STA thread.

use aurel_fs::{ErrorKind, FsError, FsResult};
use std::path::{Path, PathBuf};
use std::time::Instant;
use windows::core::{BSTR, GUID, HSTRING, PCWSTR};
use windows::Win32::System::Com::{
    CLSIDFromProgID, CoCreateInstance, IDispatch, CLSCTX_INPROC_SERVER, CLSCTX_LOCAL_SERVER, DISPATCH_FLAGS, DISPATCH_METHOD, DISPATCH_PROPERTYGET, DISPPARAMS,
};
use windows::Win32::System::Search::{CSearchManager, ISearchManager};
use windows::Win32::System::Variant::VARIANT;

/// Is the Windows Search service running and does its catalog include `path`?
pub fn is_indexed(path: &Path) -> bool {
    unsafe {
        let Ok(mgr) = CoCreateInstance::<_, ISearchManager>(&CSearchManager, None, CLSCTX_LOCAL_SERVER | CLSCTX_INPROC_SERVER) else { return false };
        let Ok(cat) = mgr.GetCatalog(&HSTRING::from("SystemIndex")) else { return false };
        let Ok(scope) = cat.GetCrawlScopeManager() else { return false };
        let url = format!("file:///{}", aurel_fs::path::display_string(path).replace('\\', "/"));
        scope.IncludedInCrawlScope(&HSTRING::from(url)).map(|b| b.as_bool()).unwrap_or(false)
    }
}

fn err(e: windows::core::Error) -> FsError {
    FsError::new(ErrorKind::Unsupported, format!("Windows Search: {}", e.message()))
}

/// IDispatch late binding: `obj.name(args…)`.
unsafe fn call(obj: &IDispatch, name: &str, kind: DISPATCH_FLAGS, args: &[VARIANT]) -> windows::core::Result<VARIANT> {
    let w = crate::com::wide(name);
    let names = [PCWSTR(w.as_ptr())];
    let mut id = 0i32;
    obj.GetIDsOfNames(&GUID::zeroed(), names.as_ptr(), 1, 0x0400, &mut id)?;
    // DISPPARAMS takes the arguments in reverse order
    let mut rev: Vec<VARIANT> = args.iter().rev().cloned().collect();
    let params = DISPPARAMS { rgvarg: rev.as_mut_ptr(), cArgs: rev.len() as u32, ..Default::default() };
    let mut out = VARIANT::default();
    obj.Invoke(id, &GUID::zeroed(), 0x0400, kind, &params, Some(&mut out), None, None)?;
    Ok(out)
}

/// What to look for.
pub enum Match<'a> {
    /// File names containing all words.
    Names(&'a str),
    /// The indexed text of documents (any format with an IFilter: Office, PDF with a filter, mail …).
    Contents(&'a str),
}

fn sql_quote(s: &str) -> String {
    s.replace('\'', "''")
}

/// Runs the query below `scope` and returns file-system paths (at most `max`).
pub fn search(scope: &Path, what: Match, max: usize, deadline: Instant) -> FsResult<Vec<PathBuf>> {
    let conds: Vec<String> = match what {
        Match::Names(t) => words(t).iter().map(|w| format!("System.FileName LIKE '%{}%'", sql_quote(&w.replace(['%', '_', '['], "")))).collect(),
        Match::Contents(t) => words(t).iter().map(|w| format!("CONTAINS(System.Search.Contents, '\"{}\"')", sql_quote(&w.replace('"', "")))).collect(),
    };
    if conds.is_empty() {
        return Ok(vec![]);
    }
    let scope_url = format!("file:{}", aurel_fs::path::display_string(scope).replace('\\', "/"));
    let sql = format!("SELECT TOP {} System.ItemUrl FROM SYSTEMINDEX WHERE SCOPE='{}' AND {}", max.max(1), sql_quote(&scope_url), conds.join(" AND "));
    let mut out = Vec::new();
    unsafe {
        let clsid = CLSIDFromProgID(&HSTRING::from("ADODB.Connection")).map_err(err)?;
        let conn: IDispatch = CoCreateInstance(&clsid, None, CLSCTX_INPROC_SERVER).map_err(err)?;
        call(&conn, "Open", DISPATCH_METHOD, &[VARIANT::from("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';")]).map_err(err)?;
        let rs = call(&conn, "Execute", DISPATCH_METHOD, &[VARIANT::from(sql.as_str())]).map_err(err)?;
        let rs = IDispatch::try_from(&rs).map_err(err)?;
        while out.len() < max && Instant::now() < deadline {
            let eof = call(&rs, "EOF", DISPATCH_PROPERTYGET, &[]).map_err(err)?;
            if bool::try_from(&eof).unwrap_or(true) {
                break;
            }
            let fields = IDispatch::try_from(&call(&rs, "Fields", DISPATCH_PROPERTYGET, &[]).map_err(err)?).map_err(err)?;
            let field = IDispatch::try_from(&call(&fields, "Item", DISPATCH_PROPERTYGET, &[VARIANT::from("System.ItemUrl")]).map_err(err)?).map_err(err)?;
            let v = call(&field, "Value", DISPATCH_PROPERTYGET, &[]).map_err(err)?;
            // ItemUrl is the real path (ItemPathDisplay uses localized folder names such as
            // "Главное меню" for "Start Menu", which do not exist on disk)
            if let Ok(u) = BSTR::try_from(&v) {
                let u = u.to_string();
                if let Some(p) = u.strip_prefix("file:") {
                    out.push(PathBuf::from(p.trim_start_matches('/').replace('/', "\\")));
                }
            }
            call(&rs, "MoveNext", DISPATCH_METHOD, &[]).map_err(err)?;
        }
        let _ = call(&conn, "Close", DISPATCH_METHOD, &[]);
    }
    Ok(out)
}

pub(crate) fn words(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quoted = false;
    for ch in text.chars() {
        match ch {
            '"' => quoted = !quoted,
            c if c.is_whitespace() && !quoted => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            c => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Queries the indexer; the Start Menu is indexed on every machine with Windows Search on.
    #[test]
    #[ignore = "needs a desktop session with Windows Search; run locally with --include-ignored"]
    fn indexer_answers() {
        crate::com::init_sta();
        let start = PathBuf::from(r"C:\ProgramData\Microsoft\Windows\Start Menu");
        assert!(is_indexed(&start));
        assert!(!is_indexed(Path::new(r"C:\Windows\System32\drivers")));
        let deadline = Instant::now() + std::time::Duration::from_secs(10);
        let t0 = Instant::now();
        let r = search(&start, Match::Names("windows"), 20, deadline).unwrap();
        eprintln!("names: {} in {:?}: {:?}", r.len(), t0.elapsed(), r.iter().take(3).collect::<Vec<_>>());
        assert!(!r.is_empty() && r.iter().all(|p| p.exists() && p.file_name().unwrap().to_string_lossy().to_lowercase().contains("windows")));
        let t0 = Instant::now();
        let r = search(&start, Match::Contents("[.ShellClassInfo]"), 20, deadline).unwrap();
        eprintln!("contents: {} in {:?}: {:?}", r.len(), t0.elapsed(), r.iter().take(3).collect::<Vec<_>>());
    }
}
