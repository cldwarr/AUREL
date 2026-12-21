//! The in-memory name tree: one compact node per file or folder, names in two string arenas
//! (original and lower-case), children lists only for folders.

use aurel_fs::entry::{attr, Entry};
use std::collections::HashMap;
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::Path;

pub(crate) const NONE: u32 = u32::MAX;
pub(crate) const DEAD: u32 = u32::MAX - 1;

#[derive(Clone, Copy, Debug)]
pub(crate) struct Node {
    name: u32,
    name_len: u16,
    lower: u32,
    lower_len: u16,
    pub dir: bool,
    pub parent: u32,
    pub size: u64,
    pub modified: i64,
    pub attrs: u32,
}

#[derive(Default)]
pub struct Tree {
    pub(crate) nodes: Vec<Node>,
    names: String,
    lowers: String,
    pub(crate) children: HashMap<u32, Vec<u32>>,
    /// (display path, node id), e.g. `C:\Users\me` or `D:\`
    pub(crate) roots: Vec<(String, u32)>,
    dead: usize,
}

pub(crate) fn join(dir: &str, name: &str) -> String {
    if dir.ends_with('\\') {
        format!("{dir}{name}")
    } else {
        format!("{dir}\\{name}")
    }
}

/// Lower-cases a path for comparisons and strips a trailing separator (but keeps `C:\`).
pub(crate) fn norm(p: &str) -> String {
    let mut s = p.replace('/', "\\").to_lowercase();
    while s.len() > 3 && s.ends_with('\\') {
        s.pop();
    }
    if s.len() == 2 && s.ends_with(':') {
        s.push('\\');
    }
    s
}

impl Tree {
    pub fn len(&self) -> usize {
        self.nodes.len() - self.dead
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub(crate) fn name(&self, id: u32) -> &str {
        let n = &self.nodes[id as usize];
        &self.names[n.name as usize..n.name as usize + n.name_len as usize]
    }
    pub(crate) fn lower(&self, id: u32) -> &str {
        let n = &self.nodes[id as usize];
        &self.lowers[n.lower as usize..n.lower as usize + n.lower_len as usize]
    }

    fn push(&mut self, name: &str, parent: u32, dir: bool, size: u64, modified: i64, attrs: u32) -> u32 {
        // names longer than u16::MAX bytes do not exist on Windows (255 UTF-16 units max), roots may be long paths
        let name = if name.len() > u16::MAX as usize { &name[..name.floor_char_boundary(u16::MAX as usize)] } else { name };
        let lower = name.to_lowercase();
        let lower = if lower.len() > u16::MAX as usize { lower[..lower.floor_char_boundary(u16::MAX as usize)].to_string() } else { lower };
        let node = Node {
            name: self.names.len() as u32,
            name_len: name.len() as u16,
            lower: self.lowers.len() as u32,
            lower_len: lower.len() as u16,
            dir,
            parent,
            size,
            modified,
            attrs,
        };
        self.names.push_str(name);
        self.lowers.push_str(&lower);
        let id = self.nodes.len() as u32;
        self.nodes.push(node);
        if parent != NONE {
            self.children.entry(parent).or_default().push(id);
        }
        id
    }

    pub(crate) fn add_root(&mut self, path: &str, modified: i64) -> u32 {
        let id = self.push(path, NONE, true, 0, modified, attr::DIRECTORY);
        self.roots.push((path.to_string(), id));
        id
    }

    pub(crate) fn add_entry(&mut self, parent: u32, e: &Entry) -> u32 {
        self.push(&e.name, parent, e.is_dir, e.size, e.modified, e.attrs)
    }

    pub(crate) fn update(&mut self, id: u32, e: &Entry) {
        let n = &mut self.nodes[id as usize];
        n.size = e.size;
        n.modified = e.modified;
        n.attrs = e.attrs;
    }

    pub fn path_of(&self, id: u32) -> String {
        let mut parts = Vec::new();
        let mut cur = id;
        while cur != NONE && cur != DEAD {
            parts.push(self.name(cur));
            cur = self.nodes[cur as usize].parent;
        }
        let mut out = String::new();
        for p in parts.iter().rev() {
            out = if out.is_empty() { p.to_string() } else { join(&out, p) };
        }
        out
    }

    pub(crate) fn parent_path(&self, id: u32) -> String {
        let p = self.nodes[id as usize].parent;
        if p == NONE || p == DEAD {
            String::new()
        } else {
            self.path_of(p)
        }
    }

    /// The node for a path inside one of the roots.
    pub fn find(&self, path: &str) -> Option<u32> {
        let want = norm(path);
        // the longest root that contains the path
        let (root_path, root) = self
            .roots
            .iter()
            .filter(|(r, _)| {
                let r = norm(r);
                want == r || (want.starts_with(&r) && (r.ends_with('\\') || want.as_bytes().get(r.len()) == Some(&b'\\')))
            })
            .max_by_key(|(r, _)| r.len())?;
        let rest = want[norm(root_path).len()..].trim_start_matches('\\');
        let mut cur = *root;
        for comp in rest.split('\\').filter(|c| !c.is_empty()) {
            cur = *self.children.get(&cur)?.iter().find(|&&c| self.lower(c) == comp)?;
        }
        Some(cur)
    }

    pub(crate) fn child_named(&self, parent: u32, lower: &str) -> Option<u32> {
        self.children.get(&parent)?.iter().copied().find(|&c| self.lower(c) == lower)
    }

    pub(crate) fn remove_subtree(&mut self, id: u32) {
        let parent = self.nodes[id as usize].parent;
        if parent != NONE && parent != DEAD {
            if let Some(list) = self.children.get_mut(&parent) {
                list.retain(|&c| c != id);
            }
        }
        let mut stack = vec![id];
        while let Some(n) = stack.pop() {
            if let Some(kids) = self.children.remove(&n) {
                stack.extend(kids);
            }
            if self.nodes[n as usize].parent != DEAD {
                self.nodes[n as usize].parent = DEAD;
                self.dead += 1;
            }
        }
    }

    /// Every live node below `id` (not `id` itself), depth first.
    pub(crate) fn descendants(&self, id: u32, mut f: impl FnMut(u32) -> bool) {
        let mut stack: Vec<u32> = self.children.get(&id).map(|k| k.iter().rev().copied().collect()).unwrap_or_default();
        while let Some(n) = stack.pop() {
            if !f(n) {
                return;
            }
            if let Some(k) = self.children.get(&n) {
                stack.extend(k.iter().rev().copied());
            }
        }
    }

    /// Wasted space after many deletions: worth rebuilding when more than a quarter is dead.
    pub(crate) fn fragmented(&self) -> bool {
        self.dead > 4096 && self.dead * 4 > self.nodes.len()
    }

    /// A copy without dead nodes (breadth first, so parents always come before children).
    pub(crate) fn compacted(&self) -> Tree {
        let mut out = Tree::default();
        let mut queue = std::collections::VecDeque::new();
        for (path, id) in &self.roots {
            let nid = out.add_root(path, self.nodes[*id as usize].modified);
            queue.push_back((*id, nid));
        }
        while let Some((old, new)) = queue.pop_front() {
            if let Some(kids) = self.children.get(&old) {
                for &k in kids {
                    let n = self.nodes[k as usize];
                    let nid = out.push(self.name(k), new, n.dir, n.size, n.modified, n.attrs);
                    if n.dir {
                        queue.push_back((k, nid));
                    }
                }
            }
        }
        out
    }

    // ---- on-disk cache -------------------------------------------------------------------

    const MAGIC: &'static [u8; 8] = b"AURIDX02";

    /// `header` is stored verbatim (the configuration the tree was built with).
    pub fn save(&self, file: &Path, header: &str) -> io::Result<()> {
        let owned;
        let tree: &Tree = if self.dead > 0 {
            owned = self.compacted();
            &owned
        } else {
            self
        };
        let tmp = file.with_extension("tmp");
        {
            let mut w = BufWriter::with_capacity(1 << 20, std::fs::File::create(&tmp)?);
            w.write_all(Self::MAGIC)?;
            w.write_all(&(header.len() as u32).to_le_bytes())?;
            w.write_all(header.as_bytes())?;
            w.write_all(&(tree.nodes.len() as u32).to_le_bytes())?;
            for (i, n) in tree.nodes.iter().enumerate() {
                let name = tree.name(i as u32).as_bytes();
                w.write_all(&n.parent.to_le_bytes())?;
                w.write_all(&[n.dir as u8])?;
                w.write_all(&n.size.to_le_bytes())?;
                w.write_all(&n.modified.to_le_bytes())?;
                w.write_all(&n.attrs.to_le_bytes())?;
                w.write_all(&(name.len() as u32).to_le_bytes())?;
                w.write_all(name)?;
            }
            w.flush()?;
        }
        std::fs::rename(&tmp, file)
    }

    pub fn load(file: &Path) -> io::Result<(Tree, String)> {
        let mut r = BufReader::with_capacity(1 << 20, std::fs::File::open(file)?);
        let mut magic = [0u8; 8];
        r.read_exact(&mut magic)?;
        if &magic != Self::MAGIC {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "not an AUREL index"));
        }
        let mut b4 = [0u8; 4];
        let mut b8 = [0u8; 8];
        let mut b1 = [0u8; 1];
        r.read_exact(&mut b4)?;
        let hlen = u32::from_le_bytes(b4) as usize;
        if hlen > 1 << 20 {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "corrupt index"));
        }
        let mut header = vec![0u8; hlen];
        r.read_exact(&mut header)?;
        let header = String::from_utf8_lossy(&header).into_owned();
        r.read_exact(&mut b4)?;
        let count = u32::from_le_bytes(b4) as usize;
        let mut t = Tree::default();
        t.nodes.reserve(count);
        let mut name = Vec::new();
        for i in 0..count {
            r.read_exact(&mut b4)?;
            let parent = u32::from_le_bytes(b4);
            r.read_exact(&mut b1)?;
            r.read_exact(&mut b8)?;
            let size = u64::from_le_bytes(b8);
            r.read_exact(&mut b8)?;
            let modified = i64::from_le_bytes(b8);
            r.read_exact(&mut b4)?;
            let attrs = u32::from_le_bytes(b4);
            r.read_exact(&mut b4)?;
            let len = u32::from_le_bytes(b4) as usize;
            if len > 1 << 16 || (parent != NONE && parent as usize >= i) {
                return Err(io::Error::new(io::ErrorKind::InvalidData, "corrupt index"));
            }
            name.resize(len, 0);
            r.read_exact(&mut name)?;
            let s = String::from_utf8_lossy(&name);
            if parent == NONE {
                t.add_root(&s, modified);
            } else {
                t.push(&s, parent, b1[0] != 0, size, modified, attrs);
            }
        }
        Ok((t, header))
    }
}
