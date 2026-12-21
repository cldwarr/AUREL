/** How well `text` answers `query` (0: not at all). Whole prefix > start of a word > anywhere > letters in order. */
export function score(text: string, query: string): number {
  const s = text.toLowerCase();
  const q = query.toLowerCase();
  if (!q) return 1;
  const at = s.indexOf(q);
  if (at === 0) return s.length === q.length ? 100 : 80;
  if (at > 0) return /[\p{L}\p{N}]/u.test(s[at - 1]) ? 40 : 60;
  // every word of the query somewhere ("new fold", "down 2024")
  const words = q.split(/\s+/).filter(Boolean);
  if (words.length > 1 && words.every((w) => s.includes(w))) return 30;
  // initials and gaps ("ntd" → New Text Document); two letters would match almost anything
  if (q.length < 3 || words.length > 1) return 0;
  let i = 0;
  let starts = 0;
  for (let j = 0; j < s.length && i < q.length; j++) {
    if (s[j] !== q[i]) continue;
    if (j === 0 || !/[\p{L}\p{N}]/u.test(s[j - 1])) starts++;
    i++;
  }
  return i === q.length && starts >= 2 ? 10 + starts : 0;
}

/** The entries that match, best first; equal ones keep their order. An entry can answer to several names. */
export function rank<T>(list: T[], query: string, names: (x: T) => (string | undefined)[]): T[] {
  return list
    .map((x) => ({ x, s: Math.max(...names(x).map((n) => (n ? score(n, query) : 0))) }))
    .filter((e) => e.s > 0)
    .sort((a, b) => b.s - a.s)
    .map((e) => e.x);
}
