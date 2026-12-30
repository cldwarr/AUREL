use super::*;

fn noop() -> impl FnMut(&Status) {
    |_| {}
}

/// Builds a ZIP with the given (name, content) entries; names ending in `/` are folders.
fn make_zip(path: &Path, entries: &[(&str, &[u8])]) {
    let f = File::create(path).unwrap();
    let mut z = zip::ZipWriter::new(f);
    let opts = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    for (name, data) in entries {
        if name.ends_with('/') {
            z.add_directory(name.to_string(), opts).unwrap();
        } else {
            z.start_file(name.to_string(), opts).unwrap();
            z.write_all(data).unwrap();
        }
    }
    z.finish().unwrap();
}

fn tree(dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    fn walk(base: &Path, dir: &Path, out: &mut Vec<String>) {
        for e in fs::read_dir(dir).unwrap() {
            let e = e.unwrap();
            let rel = e.path().strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/");
            if e.file_type().unwrap().is_dir() {
                out.push(format!("{rel}/"));
                walk(base, &e.path(), out);
            } else {
                out.push(rel);
            }
        }
    }
    walk(dir, dir, &mut out);
    out.sort();
    out
}

#[test]
fn browse_lists_one_level_with_implicit_folders() {
    let t = tempfile::tempdir().unwrap();
    let z = t.path().join("a.zip");
    make_zip(&z, &[("readme.txt", b"hi"), ("docs/x/deep.txt", b"1"), ("docs/b.txt", b"22"), ("empty/", b"")]);
    let root = list_zip(&z, "").unwrap();
    let mut names: Vec<_> = root.iter().map(|e| (e.name.clone(), e.is_dir)).collect();
    names.sort();
    assert_eq!(names, vec![("docs".into(), true), ("empty".into(), true), ("readme.txt".into(), false)]);
    let docs = list_zip(&z, "docs").unwrap();
    assert_eq!(docs.len(), 2);
    assert!(docs.iter().any(|e| e.name == "b.txt" && e.size == 2));
    // case-insensitive like Windows paths
    assert_eq!(list_zip(&z, "DOCS/X").unwrap()[0].name, "deep.txt");
    assert!(list_zip(&z, "nope").is_err());
    // a path inside the archive is recognised; a real folder named *.zip is not an archive
    let (arc, inner) = split_browsable(&z.join("docs").join("x")).unwrap();
    assert_eq!(arc, z);
    assert_eq!(inner, "docs/x");
    fs::create_dir(t.path().join("folder.zip")).unwrap();
    assert!(split_browsable(&t.path().join("folder.zip")).is_none());
}

#[test]
fn extraction_never_leaves_the_destination() {
    let t = tempfile::tempdir().unwrap();
    let z = t.path().join("evil.zip");
    make_zip(&z, &[("../escape.txt", b"x"), ("ok/../../escape2.txt", b"x"), ("/abs.txt", b"x"), ("C:/win.txt", b"x"), ("good/con.txt", b"x"), ("good/a?b.txt", b"x")]);
    let out = t.path().join("out");
    fs::create_dir(&out).unwrap();
    let r = extract(&z, &out, Target::NewFolder, &AtomicBool::new(false), &mut noop()).unwrap();
    assert!(!t.path().join("escape.txt").exists());
    assert!(!t.path().join("escape2.txt").exists());
    assert_eq!(r.skipped.len(), 4, "{:?}", r.skipped);
    assert_eq!(tree(&out), vec!["evil/", "evil/good/", "evil/good/_con.txt", "evil/good/a_b.txt"]);
}

#[test]
fn extraction_never_overwrites() {
    let t = tempfile::tempdir().unwrap();
    let z = t.path().join("p.zip");
    make_zip(&z, &[("a.txt", b"new"), ("dir/b.txt", b"new")]);
    fs::write(t.path().join("a.txt"), b"old").unwrap();
    fs::create_dir(t.path().join("dir")).unwrap();
    let r = extract(&z, t.path(), Target::Here, &AtomicBool::new(false), &mut noop()).unwrap();
    assert_eq!(fs::read(t.path().join("a.txt")).unwrap(), b"old");
    assert_eq!(fs::read(t.path().join("a (2).txt")).unwrap(), b"new");
    assert_eq!(fs::read(t.path().join("dir (2)").join("b.txt")).unwrap(), b"new");
    assert_eq!(r.completed, 2);
    // a second "Extract All" gets its own folder
    let r1 = extract(&z, t.path(), Target::NewFolder, &AtomicBool::new(false), &mut noop()).unwrap();
    let r2 = extract(&z, t.path(), Target::NewFolder, &AtomicBool::new(false), &mut noop()).unwrap();
    assert!(r1.created[0].ends_with("\\p"));
    assert!(r2.created[0].ends_with("\\p (2)"));
}

#[test]
fn create_then_extract_round_trip_and_copy_out() {
    let t = tempfile::tempdir().unwrap();
    let src = t.path().join("src");
    fs::create_dir_all(src.join("sub")).unwrap();
    fs::write(src.join("one.txt"), b"1").unwrap();
    fs::write(src.join("sub").join("Привет.txt"), "привет".as_bytes()).unwrap();
    let (zip_path, rep) = create_zip(&[src.clone()], t.path(), "src.zip", &AtomicBool::new(false), &mut noop()).unwrap();
    assert_eq!(rep.completed, 2);
    assert!(zip_path.ends_with("src.zip"));
    // never overwrites an existing archive
    let (second, _) = create_zip(&[src.join("one.txt")], t.path(), "src.zip", &AtomicBool::new(false), &mut noop()).unwrap();
    assert!(second.ends_with("src (2).zip"));
    assert!(!t.path().read_dir().unwrap().any(|e| e.unwrap().file_name().to_string_lossy().ends_with(".aurel-partial")));

    let names: Vec<_> = list_zip(&zip_path, "src/sub").unwrap().into_iter().map(|e| e.name).collect();
    assert_eq!(names, vec!["Привет.txt"]);

    let out = t.path().join("out");
    fs::create_dir(&out).unwrap();
    extract(&zip_path, &out, Target::Here, &AtomicBool::new(false), &mut noop()).unwrap();
    assert_eq!(fs::read_to_string(out.join("src").join("sub").join("Привет.txt")).unwrap(), "привет");

    // copying one folder out of a browsed zip re-roots it at that folder
    let out2 = t.path().join("out2");
    fs::create_dir(&out2).unwrap();
    let r = extract_entries(&zip_path, &["src/sub".into()], &out2, &AtomicBool::new(false), &mut noop()).unwrap();
    assert_eq!(tree(&out2), vec!["sub/", "sub/Привет.txt"]);
    assert_eq!(r.created.len(), 1);

    // opening a file from the archive extracts a read-only copy
    let p = extract_for_open(&zip_path, "src/one.txt").unwrap();
    assert_eq!(fs::read(&p).unwrap(), b"1");
    assert!(fs::metadata(&p).unwrap().permissions().readonly());
}

#[test]
fn cancelled_extract_all_leaves_nothing() {
    let t = tempfile::tempdir().unwrap();
    let z = t.path().join("big.zip");
    make_zip(&z, &[("a.bin", &[7u8; 300_000]), ("b.bin", &[8u8; 300_000])]);
    let cancel = AtomicBool::new(true);
    let r = extract(&z, t.path(), Target::NewFolder, &cancel, &mut noop()).unwrap();
    assert!(r.cancelled);
    assert!(!t.path().join("big").exists());
}

#[test]
fn tar_gz_extracts_and_skips_links() {
    let t = tempfile::tempdir().unwrap();
    let p = t.path().join("t.tar.gz");
    {
        let gz = flate2::write::GzEncoder::new(File::create(&p).unwrap(), flate2::Compression::default());
        let mut b = tar::Builder::new(gz);
        let mut h = tar::Header::new_gnu();
        h.set_size(5);
        h.set_mode(0o644);
        h.set_cksum();
        b.append_data(&mut h, "dir/file.txt", &b"hello"[..]).unwrap();
        let mut l = tar::Header::new_gnu();
        l.set_entry_type(tar::EntryType::Symlink);
        l.set_size(0);
        b.append_link(&mut l, "dir/link", "/etc/passwd").unwrap();
        b.into_inner().unwrap().finish().unwrap();
    }
    let r = extract(&p, t.path(), Target::NewFolder, &AtomicBool::new(false), &mut noop()).unwrap();
    assert_eq!(fs::read(t.path().join("t").join("dir").join("file.txt")).unwrap(), b"hello");
    assert!(!t.path().join("t").join("dir").join("link").exists());
    assert_eq!(r.skipped, vec!["dir/link".to_string()]);
}

#[test]
fn names_are_made_safe() {
    assert_eq!(sanitize_component("a:b"), "a_b");
    assert_eq!(sanitize_component("NUL.txt"), "_NUL.txt");
    assert_eq!(sanitize_component("end."), "end_");
    assert_eq!(archive_stem("photos.tar.gz"), "photos");
    assert_eq!(archive_stem("x.zip"), "x");
    assert!(components("a/../../b").is_none());
    assert_eq!(components("./a//b/").unwrap(), vec!["a", "b"]);
}

#[test]
fn seven_zip_extracts() {
    let t = tempfile::tempdir().unwrap();
    let src = t.path().join("pack");
    fs::create_dir_all(src.join("inner")).unwrap();
    fs::write(src.join("inner").join("a.txt"), b"seven").unwrap();
    let p = t.path().join("pack.7z");
    sevenz_rust2::compress_to_path(&src, &p).unwrap();
    let out = t.path().join("out");
    fs::create_dir(&out).unwrap();
    let r = extract(&p, &out, Target::NewFolder, &AtomicBool::new(false), &mut noop()).unwrap();
    assert_eq!(r.completed, 1);
    let files: Vec<_> = tree(&out).into_iter().filter(|f| f.ends_with("a.txt")).collect();
    assert_eq!(files.len(), 1, "{:?}", tree(&out));
    assert_eq!(fs::read(out.join(files[0].replace('/', "\\"))).unwrap(), b"seven");
}

#[test]
fn cancel_during_member_copy_preserves_existing_file_and_report() {
    let dir = tempfile::tempdir().unwrap();
    let existing = dir.path().join("large.bin");
    fs::write(&existing, b"existing").unwrap();
    let cancel = AtomicBool::new(false);
    let mut progress = |status: &Status| {
        if status.bytes_done > 0 { cancel.store(true, Ordering::Relaxed); }
    };
    let mut cx = Ctx {
        cancel: &cancel, status: Status::default(), on_progress: &mut progress,
        last_emit: std::time::Instant::now() - Duration::from_secs(1),
    };
    let mut writer = Writer::new(dir.path().to_owned(), 0);
    let mut reader = std::io::repeat(1).take(128 << 20);
    let err = writer.file(&mut cx, &["large.bin".into()], "large.bin", &mut reader, None).unwrap_err();
    assert_eq!(err.kind, ErrorKind::Cancelled);
    assert_eq!(tree(dir.path()), vec!["large.bin"]);
    assert_eq!(fs::read(existing).unwrap(), b"existing");
    assert!(writer.created.is_empty());
}
