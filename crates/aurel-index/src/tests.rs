use super::*;
use std::fs;
use std::io::Write;
use std::time::Duration;

fn cfg(root: &std::path::Path) -> Config {
    Config { roots: vec![root.to_string_lossy().into_owned()], excluded: vec![] }
}

fn q(text: &str) -> Query {
    Query { text: text.into(), max_results: 1000, ..Default::default() }
}

fn names(r: &Results) -> Vec<String> {
    let mut v: Vec<String> = r.items.iter().map(|h| h.name.clone()).collect();
    v.sort();
    v
}

fn make_tree(dir: &std::path::Path) {
    fs::create_dir_all(dir.join("Документы/Отчёты")).unwrap();
    fs::create_dir_all(dir.join("src/node_modules/pkg")).unwrap();
    fs::write(dir.join("Документы/Отчёты/годовой отчёт.txt"), "Выручка выросла на 12 %").unwrap();
    fs::write(dir.join("Документы/план.md"), "# План\nзапустить AUREL").unwrap();
    fs::write(dir.join("src/main.rs"), "fn main() { println!(\"hello world\"); }").unwrap();
    fs::write(dir.join("src/node_modules/pkg/index.js"), "module.exports = 1").unwrap();
    fs::write(dir.join("big.bin"), vec![0u8; 300_000]).unwrap();
}

#[test]
fn scan_and_query() {
    let t = tempfile::tempdir().unwrap();
    make_tree(t.path());
    let stop = AtomicBool::new(false);
    let progress = AtomicUsize::new(0);
    let tree = scan::scan(&cfg(t.path()), &stop, &progress);
    assert_eq!(tree.len(), 1 + 10); // root + 4 dirs... (counted below)
    let r = query::search(&tree, &q("отчёт"));
    assert_eq!(names(&r), vec!["Отчёты", "годовой отчёт.txt"]);
    // all words, case-insensitive, wildcards match the whole name
    assert_eq!(names(&query::search(&tree, &q("ГОДОВОЙ txt"))), vec!["годовой отчёт.txt"]);
    assert_eq!(names(&query::search(&tree, &q("*.rs"))), vec!["main.rs"]);
    assert_eq!(names(&query::search(&tree, &q("ext:md;js"))), vec!["index.js", "план.md"]);
    assert_eq!(names(&query::search(&tree, &q("folder: modules"))), vec!["node_modules"]);
    // size filter
    let mut big = q("");
    big.min_size = Some(100_000);
    assert_eq!(names(&query::search(&tree, &big)), vec!["big.bin"]);
    // scope
    let mut scoped = q("index");
    scoped.scope = Some(t.path().join("Документы").to_string_lossy().into_owned());
    assert!(query::search(&tree, &scoped).items.is_empty());
    scoped.scope = Some(t.path().join("SRC").to_string_lossy().into_owned());
    assert_eq!(names(&query::search(&tree, &scoped)), vec!["index.js"]);
    // outside the index
    scoped.scope = Some("Z:\\nowhere".into());
    assert!(!query::search(&tree, &scoped).covered);
    // the parent path is a full display path
    let r = query::search(&tree, &q("main.rs"));
    assert_eq!(r.items[0].parent, t.path().join("src").to_string_lossy());
}

#[test]
fn excluded_folders_are_skipped() {
    let t = tempfile::tempdir().unwrap();
    make_tree(t.path());
    let mut c = cfg(t.path());
    c.excluded = vec![t.path().join("src").join("node_modules").to_string_lossy().into_owned()];
    let tree = scan::scan(&c, &AtomicBool::new(false), &AtomicUsize::new(0));
    assert!(query::search(&tree, &q("index.js")).items.is_empty());
    assert_eq!(names(&query::search(&tree, &q("node_modules"))), vec!["node_modules"]);
}

#[test]
fn refresh_reconciles_one_folder() {
    let t = tempfile::tempdir().unwrap();
    make_tree(t.path());
    let c = cfg(t.path());
    let ex = scan::Excludes::new(&c);
    let mut tree = scan::scan(&c, &AtomicBool::new(false), &AtomicUsize::new(0));
    let docs = t.path().join("Документы");
    fs::remove_dir_all(docs.join("Отчёты")).unwrap();
    fs::create_dir_all(docs.join("Новая/Глубже")).unwrap();
    fs::write(docs.join("Новая/Глубже/файл.txt"), "x").unwrap();
    assert!(scan::refresh_dir(&mut tree, &ex, &docs.to_string_lossy()));
    assert!(query::search(&tree, &q("годовой")).items.is_empty());
    assert_eq!(names(&query::search(&tree, &q("файл"))), vec!["файл.txt"]);
    // compaction keeps everything that is alive
    let before = tree.len();
    let c2 = tree.compacted();
    assert_eq!(c2.len(), before);
    assert_eq!(names(&query::search(&c2, &q("файл"))), vec!["файл.txt"]);
}

#[test]
fn cache_roundtrip() {
    let t = tempfile::tempdir().unwrap();
    make_tree(t.path());
    let tree = scan::scan(&cfg(t.path()), &AtomicBool::new(false), &AtomicUsize::new(0));
    let file = t.path().join("index.bin");
    tree.save(&file, "hdr").unwrap();
    let (back, h) = Tree::load(&file).unwrap();
    assert_eq!(h, "hdr");
    assert_eq!(back.len(), tree.len());
    assert_eq!(names(&query::search(&back, &q("план"))), vec!["план.md"]);
    // garbage is rejected, not trusted
    fs::write(&file, b"AURIDX02\xff\xff\xff\xff").unwrap();
    assert!(Tree::load(&file).is_err());
}

#[test]
fn live_updates_through_the_service() {
    let t = tempfile::tempdir().unwrap();
    make_tree(t.path());
    let idx = Index::new(Some(t.path().join("cache").join("index.bin")));
    idx.configure(cfg(t.path()), true);
    let wait = |f: &dyn Fn() -> bool| {
        for _ in 0..100 {
            if f() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        false
    };
    assert!(wait(&|| idx.status().state == "ready" && idx.ready()));
    fs::write(t.path().join("src").join("новый модуль.rs"), "x").unwrap();
    assert!(wait(&|| !idx.search(&q("новый модуль")).items.is_empty()), "created file shows up");
    fs::remove_file(t.path().join("src").join("main.rs")).unwrap();
    assert!(wait(&|| idx.search(&q("main.rs")).items.is_empty()), "deleted file disappears");
    // the cache was written after the scan; a new service starts from it
    assert!(wait(&|| t.path().join("cache").join("index.bin").exists()));
    let idx2 = Index::new(Some(t.path().join("cache").join("index.bin")));
    idx2.configure(cfg(t.path()), true);
    assert!(!idx2.search(&q("план")).items.is_empty(), "searchable straight from the cache");
}

#[test]
fn content_search() {
    let t = tempfile::tempdir().unwrap();
    make_tree(t.path());
    // UTF-16 text and a minimal docx
    let mut u16f = vec![0xFF, 0xFE];
    for u in "Секретный ключ: AUREL".encode_utf16() {
        u16f.extend(u.to_le_bytes());
    }
    fs::write(t.path().join("utf16.txt"), u16f).unwrap();
    {
        let f = fs::File::create(t.path().join("письмо.docx")).unwrap();
        let mut z = zip::ZipWriter::new(f);
        z.start_file("word/document.xml", zip::write::SimpleFileOptions::default()).unwrap();
        z.write_all(br#"<w:document><w:body><w:p><w:r><w:t>Tom &amp; Jerry</w:t></w:r></w:p></w:body></w:document>"#).unwrap();
        z.finish().unwrap();
    }
    let stop = AtomicBool::new(false);
    let files = walk_candidates(t.path(), 10_000, &stop);
    assert!(!files.iter().any(|p| p.ends_with("big.bin")), "binary formats are not read");
    let hits = |text: &str| {
        let mut v: Vec<String> = content::search_files(&files, text, 100, Duration::from_secs(10), &stop).matches.iter().map(|p| p.file_name().unwrap().to_string_lossy().into_owned()).collect();
        v.sort();
        v
    };
    assert_eq!(hits("выручка"), vec!["годовой отчёт.txt"]);
    assert_eq!(hits("HELLO world"), vec!["main.rs"]);
    assert_eq!(hits("секретный"), vec!["utf16.txt"]);
    assert_eq!(hits("tom & jerry"), vec!["письмо.docx"]);
    assert!(hits("нет такого текста").is_empty());
}
