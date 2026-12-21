//! Name queries over the tree: words (all must match), `*`/`?` wildcards, quoted phrases,
//! `ext:a;b`, `folder:`, `file:`, plus structured filters (size, date, kind) from the UI.

use crate::tree::Tree;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Sort {
    #[default]
    NameAsc,
    NameDesc,
    SizeAsc,
    SizeDesc,
    ModifiedAsc,
    ModifiedDesc,
    ExtensionAsc,
    ExtensionDesc,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Query {
    pub text: String,
    /// Only below this folder.
    pub scope: Option<String>,
    pub folders_only: bool,
    pub files_only: bool,
    /// Lower-case extensions without the dot (files only).
    pub exts: Vec<String>,
    pub min_size: Option<u64>,
    /// Exclusive.
    pub max_size: Option<u64>,
    pub modified_from: Option<i64>,
    /// Exclusive.
    pub modified_to: Option<i64>,
    pub max_results: usize,
    pub sort: Sort,
}

/// Same shape as Everything results, so the UI treats both alike.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hit {
    pub name: String,
    pub parent: String,
    pub is_dir: bool,
    pub size: i64,
    pub modified: i64,
    pub attributes: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Results {
    pub items: Vec<Hit>,
    pub total: usize,
    /// False when the scope is outside the indexed folders (nothing was searched).
    pub covered: bool,
}

enum Term {
    Sub(String),
    Glob(Vec<char>),
}

pub(crate) struct Matcher {
    terms: Vec<Term>,
    exts: Vec<String>,
    folders_only: bool,
    files_only: bool,
    min_size: Option<u64>,
    max_size: Option<u64>,
    from: Option<i64>,
    to: Option<i64>,
}

/// Splits on spaces, keeping "quoted phrases" together.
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

impl Matcher {
    pub fn new(q: &Query) -> Self {
        let mut m = Matcher {
            terms: Vec::new(),
            exts: q.exts.iter().map(|e| e.trim_start_matches('.').to_lowercase()).collect(),
            folders_only: q.folders_only,
            files_only: q.files_only,
            min_size: q.min_size,
            max_size: q.max_size,
            from: q.modified_from,
            to: q.modified_to,
        };
        for w in words(&q.text) {
            let lw = w.to_lowercase();
            if let Some(e) = lw.strip_prefix("ext:") {
                m.exts.extend(e.split([';', ',']).filter(|x| !x.is_empty()).map(|x| x.trim_start_matches('.').to_string()));
                m.files_only = true;
            } else if lw == "folder:" {
                m.folders_only = true;
            } else if lw == "file:" {
                m.files_only = true;
            } else if lw.contains('*') || lw.contains('?') {
                m.terms.push(Term::Glob(lw.chars().collect()));
            } else {
                m.terms.push(Term::Sub(lw));
            }
        }
        m
    }

    pub fn is_empty(&self) -> bool {
        self.terms.is_empty() && self.exts.is_empty() && !self.folders_only && !self.files_only && self.min_size.is_none() && self.max_size.is_none() && self.from.is_none() && self.to.is_none()
    }

    pub fn matches(&self, lower: &str, dir: bool, size: u64, modified: i64) -> bool {
        if (self.folders_only && !dir) || (self.files_only && dir) {
            return false;
        }
        if !self.exts.is_empty() {
            if dir {
                return false;
            }
            let ext = lower.rsplit_once('.').map(|(_, e)| e).unwrap_or("");
            if !self.exts.iter().any(|e| e == ext) {
                return false;
            }
        }
        if self.min_size.is_some() || self.max_size.is_some() {
            if dir {
                return false;
            }
            if self.min_size.is_some_and(|m| size < m) || self.max_size.is_some_and(|m| size >= m) {
                return false;
            }
        }
        if self.from.is_some_and(|f| modified < f) || self.to.is_some_and(|t| modified >= t) {
            return false;
        }
        self.terms.iter().all(|t| match t {
            Term::Sub(s) => lower.contains(s.as_str()),
            Term::Glob(g) => glob(g, &lower.chars().collect::<Vec<_>>()),
        })
    }
}

/// `*` = any run, `?` = one character; matches the whole name.
pub(crate) fn glob(p: &[char], s: &[char]) -> bool {
    let (mut pi, mut si) = (0, 0);
    let (mut star, mut mark) = (usize::MAX, 0);
    while si < s.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == s[si]) {
            pi += 1;
            si += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star = pi;
            mark = si;
            pi += 1;
        } else if star != usize::MAX {
            pi = star + 1;
            mark += 1;
            si = mark;
        } else {
            return false;
        }
    }
    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }
    pi == p.len()
}

pub fn search(tree: &Tree, q: &Query) -> Results {
    let m = Matcher::new(q);
    let max = q.max_results.max(1);
    let start = match &q.scope {
        Some(s) => match tree.find(s) {
            Some(id) => Some(id),
            None => return Results { items: vec![], total: 0, covered: false },
        },
        None => None,
    };
    if m.is_empty() {
        return Results { items: vec![], total: 0, covered: true };
    }
    let mut ids: Vec<u32> = Vec::new();
    let mut visit = |id: u32| {
        let n = &tree.nodes[id as usize];
        if m.matches(tree.lower(id), n.dir, n.size, n.modified) {
            ids.push(id);
        }
        true
    };
    match start {
        Some(id) => tree.descendants(id, &mut visit),
        None => {
            for (_, r) in &tree.roots {
                tree.descendants(*r, &mut visit);
            }
        }
    }
    let total = ids.len();
    // order the ids by the node data first, so paths are only built for the hits that are returned
    let size = |i: &u32| tree.nodes[*i as usize].size;
    let modified = |i: &u32| tree.nodes[*i as usize].modified;
    let ext = |i: &u32| if tree.nodes[*i as usize].dir { "" } else { tree.lower(*i).rsplit_once('.').map(|(_, e)| e).unwrap_or("") };
    match q.sort {
        Sort::NameAsc => ids.sort_by(|a, b| tree.lower(*a).cmp(tree.lower(*b))),
        Sort::NameDesc => ids.sort_by(|a, b| tree.lower(*b).cmp(tree.lower(*a))),
        Sort::SizeAsc => ids.sort_by_key(size),
        Sort::SizeDesc => ids.sort_by_key(|i| std::cmp::Reverse(size(i))),
        Sort::ModifiedAsc => ids.sort_by_key(modified),
        Sort::ModifiedDesc => ids.sort_by_key(|i| std::cmp::Reverse(modified(i))),
        Sort::ExtensionAsc => ids.sort_by(|a, b| ext(a).cmp(ext(b))),
        Sort::ExtensionDesc => ids.sort_by(|a, b| ext(b).cmp(ext(a))),
    }
    ids.truncate(max);
    let items = ids
        .iter()
        .map(|&id| {
            let n = &tree.nodes[id as usize];
            Hit { name: tree.name(id).to_string(), parent: tree.parent_path(id), is_dir: n.dir, size: if n.dir { -1 } else { n.size as i64 }, modified: n.modified, attributes: n.attrs }
        })
        .collect();
    Results { items, total, covered: true }
}

pub(crate) fn sort_hits(items: &mut [Hit], sort: Sort) {
    let ext = |h: &Hit| if h.is_dir { String::new() } else { h.name.rsplit_once('.').map(|(_, e)| e.to_lowercase()).unwrap_or_default() };
    match sort {
        Sort::NameAsc => items.sort_by_cached_key(|h| h.name.to_lowercase()),
        Sort::NameDesc => items.sort_by_cached_key(|h| std::cmp::Reverse(h.name.to_lowercase())),
        Sort::SizeAsc => items.sort_by_key(|h| h.size),
        Sort::SizeDesc => items.sort_by_key(|h| std::cmp::Reverse(h.size)),
        Sort::ModifiedAsc => items.sort_by_key(|h| h.modified),
        Sort::ModifiedDesc => items.sort_by_key(|h| std::cmp::Reverse(h.modified)),
        Sort::ExtensionAsc => items.sort_by_cached_key(ext),
        Sort::ExtensionDesc => items.sort_by_cached_key(|h| std::cmp::Reverse(ext(h))),
    }
}
