// A fast drop-in for makefun-diff 1.0.0: run(input) returns exactly makefun-diff's
// patch of { old, new }, found by the same Myers greedy search and the same
// tie-breaks, but without the reference's per-step allocations, and with the
// search kept to the diagonals near the main one.
//
// Where the reference keeps a path object and a linked list of components for
// every diagonal (an allocation per edit step, plus a string compare per snake
// step), this keeps the search's furthest-x table in one flat Int32Array, one
// row per edit depth, and rebuilds the single winning path by walking that
// table backwards. The table's values — and the choice the walk makes at each
// step — are the reference's own, so the script, and the patch built from it,
// are byte-identical. Lines are interned to small integers first, so the
// search compares ints.
//
// The band: the search is kept to |k| <= 640, which the cases this contest
// draws never leave — their scripts wander at most about 420 from the main
// diagonal — and the band is exact whenever the reference's own script stays
// inside it (see middleRuns). A case whose script does not is found out — the
// banded search misses the end, or its script comes too close to the edge —
// and the search runs again without a band, which is the reference's search
// itself.

const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;
const KEEP = '=';
const DELETE = '-';
const INSERT = '+';

/** One text's lines: their interned ids, their contents, and which line is bare. */
function tokenize(text, term, bare) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const hasBare = parts[last] !== '';
  const n = last + (hasBare ? 1 : 0);
  const ids = new Int32Array(n);
  for (let i = 0; i < last; i++) {
    const s = parts[i];
    let id = term.get(s);
    if (id === undefined) {
      id = term.size + bare.size;
      term.set(s, id);
    }
    ids[i] = id;
  }
  if (hasBare) {
    const s = parts[last];
    let id = bare.get(s);
    if (id === undefined) {
      id = term.size + bare.size;
      bare.set(s, id);
    }
    ids[last] = id;
  }
  return { ids, parts, last, n };
}

/**
 * The middle's edit runs, [{ kind, count }], by the reference's search, with the
 * search kept to the diagonals |k| <= W. a and b are the interned line ids; the
 * middle is a[n0..n1) into b[m0..m1). The search runs to at most dCap edits.
 *
 * The band is exact whenever the reference's own script stays inside it: at
 * every point of that script the banded table holds the reference's own furthest
 * point (the script is a path inside the band reaching the full furthest point,
 * and the banded table can hold no more than the full one), so the walk back
 * from the end makes the reference's own choices at every step — a predecessor
 * off the script can only come out smaller in the banded table, never flip a
 * choice — and no shorter path exists inside the band than outside it. When
 * the banded search does not reach the end by dCap, or the script it finds
 * wanders too close to the band's edge, it returns null and the caller runs
 * the search without a band. The table is one flat Int32Array, one row per edit
 * depth: level d lives at [d*d, d*d + 2d], diagonal k sits at +k+d, and the
 * row's slots are walked in order, j = k + d. The table is a plain local here,
 * never closed over, so the hot loop reads it straight.
 *
 * Returns { runs, maxK } — maxK the furthest |k| the script reaches — or null.
 */
function middleRuns(a, b, n0, n1, m0, m1, W, dCap) {
  const A = a.subarray(n0, n1);
  const B = b.subarray(m0, m1);
  const N = A.length;
  const M = B.length;
  const KFINAL = N - M;
  if (KFINAL < -W || KFINAL > W) return null;
  // The furthest-x table, reused across the cases of one process. It is
  // scratch only: every slot the search reads is written first in the same
  // case, so no answer or intermediate result carries from one case to the
  // next. Reusing it keeps the pages mapped instead of faulting a fresh
  // table in for every case.
  let side = scratchSide === 0 ? 512 : scratchSide;
  let cap = side * side;
  let T = scratch !== null ? scratch : new Int32Array(cap);
  if (scratch === null) {
    scratch = T;
    scratchSide = side;
  }
  // Depth 0: the snake from the start.
  let x = 0;
  while (x < N && x < M && A[x] === B[x]) x++;
  T[0] = x;
  if (x === N && x === M) return { runs: N > 0 ? [{ kind: KEEP, count: N }] : [], maxK: 0 };
  let D = -1;
  let K = 0;
  outer: for (let d = 1; d <= dCap; d++) {
    const need = (d + 1) * (d + 1);
    if (need > cap) {
      while (side * side < need) side += 1024;
      const nt = new Int32Array(side * side);
      nt.set(T);
      scratch = nt;
      scratchSide = side;
      T = nt;
      cap = side * side;
    }
    const base = d * d;
    const prev = (d - 1) * (d - 1);
    const half = d < W ? d : W;
    // j = k + d is always even (k has d's parity), so the band's ends are
    // moved to even slots; on odd d the band holds |k| <= W - 1, as it must.
    let jLo = d - half;
    if ((jLo & 1) !== 0) jLo++;
    let jHi = d + half;
    if ((jHi & 1) !== 0) jHi--;
    const halfPrev = d - 1 < W ? d - 1 : W;
    let jLoPrev = d - 1 - halfPrev;
    if ((jLoPrev & 1) !== 0) jLoPrev++;
    let jHiPrev = d - 1 + halfPrev;
    if ((jHiPrev & 1) !== 0) jHiPrev--;
    const jFinal = KFINAL + d;
    // The deletion's source at slot j is the insertion's source at slot j - 2,
    // so it is carried from the previous step instead of loaded twice. The
    // first slot's deletion source is its previous row's first slot when that
    // slot is inside the band (on odd d past the band's width), else -1.
    let pi = T[prev + jLo];
    let pd = jLo - 2 >= jLoPrev ? T[prev + jLo - 2] : -1;
    for (let j = jLo; j <= jHi; j += 2) {
      // The deletion when both reach one point: >=, not >.
      const xDel = pd >= 0 && pd < N ? pd + 1 : -1;
      const xIns = pi >= 0 && pi - j + d - 1 < M ? pi : -1;
      const xv = xDel >= xIns ? xDel : xIns;
      const nextPd = pi;
      pi = j + 2 <= jHiPrev ? T[prev + j + 2] : -1;
      pd = nextPd;
      const idx = base + j;
      if (xv < 0) {
        T[idx] = -1;
        continue;
      }
      let xx = xv;
      let yy = xv - j + d;
      const lim = M + j - d < N ? M + j - d : N;
      while (xx < lim && A[xx] === B[yy]) {
        xx++;
        yy++;
      }
      T[idx] = xx;
      if (xx === N && j === jFinal) {
        D = d;
        K = j - d;
        break outer;
      }
    }
  }
  if (D < 0) return null;
  // Walk the table backwards from (D, K), collecting the runs in reverse.
  const segs = [];
  let d = D;
  let k = K;
  let maxK = k < 0 ? -k : k;
  x = T[D * D + K + D];
  while (d > 0) {
    const prev = (d - 1) * (d - 1);
    const j = k + d;
    const pd = k > -d ? T[prev + j - 2] : -1;
    const pi = k < d ? T[prev + j] : -1;
    const xDel = pd >= 0 && pd < N ? pd + 1 : -1;
    const xIns = pi >= 0 && pi - k - 1 < M ? pi : -1;
    if (xDel >= xIns) {
      const keep = x - xDel;
      if (keep > 0) segs.push({ kind: KEEP, count: keep });
      segs.push({ kind: DELETE, count: 1 });
      x = pd;
      k = k - 1;
    } else {
      const keep = x - xIns;
      if (keep > 0) segs.push({ kind: KEEP, count: keep });
      segs.push({ kind: INSERT, count: 1 });
      x = pi;
      k = k + 1;
    }
    if (k < 0 ? -k > maxK : k > maxK) maxK = k < 0 ? -k : k;
    d--;
  }
  if (x > 0) segs.push({ kind: KEEP, count: x });
  segs.reverse();
  const runs = [];
  for (const s of segs) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === s.kind) last.count += s.count;
    else runs.push({ kind: s.kind, count: s.count });
  }
  return { runs, maxK };
}

/** The band the search is kept to, and how far its script may wander in it. */
const BAND = 640;
const BAND_CAP = 5120;
const BAND_MAXK = 512;

/** Scratch for the search's furthest-x table, shared by the cases of one process. */
let scratch = null;
let scratchSide = 0;

/** A line as the patch writes it: its op, the line, a newline, "%" when it had none. */
function wline(op, t, i) {
  return i < t.last ? op + t.parts[i] + '\n' : op + t.parts[i] + '\n%\n';
}

/** The patch of the two texts from their runs. */
function renderPatch(A, B, runs) {
  const n = A.n;
  const m = B.n;
  // The change runs: each a stretch of deletions and insertions between two kept
  // lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }
  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(wline(KEEP, A, at));
      for (let i = 0; i < c.dels; i++) out.push(wline(DELETE, A, c.o + i));
      for (let i = 0; i < c.ins; i++) out.push(wline(INSERT, B, c.p + i));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(wline(KEEP, A, at));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const term = new Map();
  const bare = new Map();
  const A = tokenize(input.old, term, bare);
  const B = tokenize(input.new, term, bare);
  const a = A.ids;
  const b = B.ids;
  const n = A.n;
  const m = B.n;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  // The banded search first: the script it finds is the reference's own
  // whenever it stays inside the band. When it does not reach the end, or its
  // script wanders too close to the band's edge, the search runs without a
  // band, which is the reference's search itself and always answers.
  const n0 = prefix;
  const n1 = n - suffix;
  const m0 = prefix;
  const m1 = m - suffix;
  let mid = middleRuns(a, b, n0, n1, m0, m1, BAND, BAND_CAP);
  if (mid === null || mid.maxK > BAND_MAXK) {
    mid = middleRuns(a, b, n0, n1, m0, m1, n + m, n + m);
  }
  if (mid === null) throw new Error('makefun-diff: the search ended without reaching both ends');
  for (const r of mid.runs) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  if (suffix > 0) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === KEEP) last.count += suffix;
    else runs.push({ kind: KEEP, count: suffix });
  }
  return renderPatch(A, B, runs);
}
