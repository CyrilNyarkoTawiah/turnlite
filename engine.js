/* TurnLite engine: tokenizer, k-gram + winnowing fingerprints, exact match
   extension, segmentation, Turnitin-parameter scoring, phrase selection,
   indicative AI heuristic. Pure ES module, no DOM. Port of the Python engine. */

const STOPWORDS = new Set(("the a an of and or to in on for with is are was were be been as at " +
  "by that this it from but not we our their its").split(" "));

export const PALETTE = ["#e53935", "#fb8c00", "#f9a825", "#43a047", "#1e88e5",
  "#8e24aa", "#00897b", "#6d4c41", "#3949ab", "#d81b60"];

/* ---------------- tokenize ---------------- */
const WORD_RE = /[A-Za-z0-9\u2019'\-]+/g;

export function tokenize(raw) {
  const tokens = [], starts = [], ends = [];
  for (const m of raw.matchAll(WORD_RE)) {
    const tok = m[0].toLowerCase().replace(/^-+|-+$/g, "");
    if (!tok) continue;
    tokens.push(tok); starts.push(m.index); ends.push(m.index + m[0].length);
  }
  return { tokens, starts, ends };
}

/* ---------------- hashing (cyrb53) ---------------- */
export function cyrb53(str, seed = 0) {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  return (h2 >>> 0) * 4294967296 + (h1 >>> 0);
}

function gramKey(tokens, i, k) { return tokens.slice(i, i + k).join("\u001f"); }
function hashGram(tokens, i, k) { return cyrb53(tokens.slice(i, i + k).join("\u001f")); }

export function kgramHashes(tokens, k = 8) {
  const out = [];
  if (tokens.length < k) return out;
  for (let i = 0; i <= tokens.length - k; i++) out.push([hashGram(tokens, i, k), i]);
  return out;
}

export function winnow(hashes, w = 5) {
  const fp = new Map();
  if (!hashes.length) return fp;
  if (hashes.length <= w) {
    let min = hashes[0];
    for (const h of hashes) if (h[0] < min[0]) min = h;
    fp.set(min[0], min[1]);
    return fp;
  }
  for (let s = 0; s <= hashes.length - w; s += w) {
    let min = hashes[s];
    for (let j = s; j < s + w; j++) if (hashes[j][0] < min[0]) min = hashes[j];
    if (!fp.has(min[0])) fp.set(min[0], min[1]);
  }
  return fp;
}

/* ---------------- matching ---------------- */
export function findMatches(tokA, tokB, k = 8, minRun = 6) {
  const a = tokA.tokens, b = tokB.tokens;
  if (a.length < k || b.length < k) return [];
  const index = new Map();
  for (let j = 0; j <= b.length - k; j++) {
    const h = hashGram(b, j, k);
    if (!index.has(h)) index.set(h, []);
    index.get(h).push(j);
  }
  const byDiag = new Map();
  for (let i = 0; i <= a.length - k; i++) {
    const h = hashGram(a, i, k);
    const js = index.get(h);
    if (!js) continue;
    for (const j of js) {
      const d = i - j;
      if (!byDiag.has(d)) byDiag.set(d, []);
      byDiag.get(d).push(j);
    }
  }
  const runs = [];
  for (const [diag, bStarts] of byDiag) {
    bStarts.sort((x, y) => x - y);
    let a1 = bStarts[0] + diag, b1 = bStarts[0], prevB = bStarts[0], len = k;
    for (let x = 1; x < bStarts.length; x++) {
      const bj = bStarts[x];
      if (bj === prevB + 1) { len++; prevB = bj; }
      else {
        if (len >= minRun) runs.push({ a1, b1, length: len });
        a1 = bj + diag; b1 = prevB = bj; len = k;
      }
    }
    if (len >= minRun) runs.push({ a1, b1, length: len });
  }
  return mergeOverlaps(runs);
}

function mergeOverlaps(runs) {
  runs.sort((p, q) => p.a1 - q.a1 || p.b1 - q.b1);
  const merged = [];
  for (const r of runs) {
    if (!merged.length) { merged.push({ ...r }); continue; }
    const prev = merged[merged.length - 1];
    if (r.a1 <= prev.a1 + prev.length) {
      const newLen = Math.max(prev.length, r.a1 + r.length - prev.a1);
      prev.length = newLen;
      continue;
    }
    merged.push({ ...r });
  }
  return merged.filter(r => r.length >= 4);
}

/* ---------------- segmentation ---------------- */
const REF_HEADINGS = /^\s*(references?|bibliography|works?\s+cited|reference\s+list|literature\s+cited)\s*:?\s*$/i;

const CITE_TAIL = /\(([^()]{0,120}?(19|20)\d{2}[^()]{0,30}?)\)|\[\d{1,3}(?:[,\u2013-]\s*\d{0,3})*\]|\(([^()]{0,80}?et al\.?,?[^()]{0,40}?)\)|\bdoi\s*[:.]?\s*10\.\d{4,9}/;

export function segment(raw) {
  const lines = [];
  let pos = 0;
  for (const line of raw.split("\n")) {
    lines.push([pos, pos + line.length, line]);
    pos += line.length + 1;
  }
  const lineKinds = [];
  let refsStarted = -1;
  for (const [ls, le, line] of lines) {
    const stripped = line.trim();
    if (REF_HEADINGS.test(line)) { if (refsStarted < 0) refsStarted = ls; continue; }
    let kind = "body";
    if (refsStarted >= 0 && ls >= refsStarted) kind = "reference";
    else if (stripped.startsWith(">")) kind = "quote";
    lineKinds.push([ls, le, kind]);
  }
  const quoteSpans = quoteSpansOf(raw, lines);
  const bounds = new Set([0, raw.length]);
  for (const [s, e] of lineKinds) { bounds.add(s); bounds.add(e); }
  for (const [s, e] of quoteSpans) { bounds.add(s); bounds.add(e); }
  const sorted = [...bounds].sort((a, b) => a - b);
  const segs = [];
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    if (a >= b) continue;
    const mid = (a + b) >> 1;
    let kind = null;
    for (const [qs, qe] of quoteSpans) if (qs <= a && b <= qe) { kind = "quote"; break; }
    if (!kind) {
      kind = "body";
      for (const [ls, le, k] of lineKinds) if (ls <= mid && mid < le) { kind = k; break; }
    }
    if (segs.length && segs[segs.length - 1].kind === kind) segs[segs.length - 1].end = b;
    else segs.push({ kind, start: a, end: b });
  }
  return segs;
}

function quoteSpansOf(raw, lines) {
  const spans = [];
  for (const [ls, le, line] of lines)
    if (line.trim().startsWith(">")) spans.push([ls, le]);
  for (const m of raw.matchAll(/[\u201c"]([^\u201d"]{15,}?)[\u201d"]/g)) {
    const after = raw.slice(m.index + m[0].length, m.index + m[0].length + 120);
    const before = raw.slice(Math.max(0, m.index - 60), m.index);
    if (CITE_TAIL.test(after) || CITE_TAIL.test(before)) spans.push([m.index, m.index + m[0].length]);
  }
  return spans;
}

/* ---------------- scoring ---------------- */
export const DEFAULT_SETTINGS = {
  exclude_quotes: true, exclude_bibliography: true, exclude_small: true,
  small_mode: "words", small_match_words: 8, small_match_percent: 1.0,
  k: 8, w: 5, min_run: 6, web_queries: 10, max_sources_per_query: 3,
};

export function applySettings(rawMatches, tok, segments, settings) {
  // normalize runs: ensure a2/b2 exist (runs may come as {a1,b1,length})
  rawMatches = rawMatches.map(m => ({
    ...m,
    runs: m.runs.map(r => ({
      ...r,
      a2: r.a2 ?? r.a1 + r.length,
      b2: r.b2 ?? r.b1 + r.length,
    })),
  }));
  const kindOfChar = makeKindIndex(segments);
  const rep = {
    overall_percent: 0, total_words: tok.tokens.length, matched_words: 0,
    sources: [], highlights: [],
    segments: segments.map(s => ({ kind: s.kind, start: s.start, end: s.end })),
    dropped_small: 0, dropped_quotes: 0, dropped_refs: 0, notes: [],
  };
  const wordKind = i => kindOfChar(tok.starts[i]);

  const perSource = new Map();
  for (const m of rawMatches) {
    if (!perSource.has(m.source_id)) perSource.set(m.source_id, new Set());
    const set = perSource.get(m.source_id);
    for (const r of m.runs) for (let i = r.a1; i < r.a2; i++) set.add(i);
  }

  const countable = new Set();
  for (let i = 0; i < tok.tokens.length; i++) {
    const k = wordKind(i);
    if (k === "body" || (k === "quote" && !settings.exclude_quotes) ||
        (k === "reference" && !settings.exclude_bibliography)) countable.add(i);
  }
  const denom = countable.size;
  if (denom === 0) {
    rep.notes.push("No countable words detected (document may be all quotes/references).");
    return rep;
  }

  let smallThr = 0;
  if (settings.exclude_small) {
    smallThr = settings.small_mode === "words"
      ? settings.small_match_words
      : Math.round(denom * settings.small_match_percent / 100);
  }

  function matchedCountable(sid, minRunTok) {
    const covered = new Set();
    for (const m of rawMatches) {
      if (m.source_id !== sid) continue;
      for (const r of m.runs) {
        if (r.length < minRunTok) continue;
        for (let i = r.a1; i < r.a2; i++) if (countable.has(i)) covered.add(i);
      }
    }
    return covered;
  }

  const candidates = [];
  for (const sid of perSource.keys())
    candidates.push([sid, matchedCountable(sid, 1).size]);
  candidates.sort((x, y) => y[1] - x[1]);

  const matchedUnion = new Set();
  candidates.forEach(([sid, n1], key) => {
    const m = rawMatches.find(x => x.source_id === sid);
    const thr = smallThr + 1;
    const nWords = matchedCountable(sid, settings.exclude_small ? thr : 1).size;
    const runsEff = m.runs
      .filter(r => r.length >= (settings.exclude_small ? thr : 1))
      .map(r => ({ a1: r.a1, a2: r.a2, b1: r.b1, b2: r.b2, length: r.length }));
    if (!runsEff.length) { rep.dropped_small += n1; return; }
    const src = {
      key, name: m.source_name, url: m.source_url, origin: m.origin || "web",
      percent: Math.round(1000 * nWords / denom) / 10,
      matched_words: nWords, runs: runsEff,
      color: PALETTE[key % PALETTE.length],
    };
    rep.sources.push(src);
    for (const r of m.runs) {
      if (r.length < (settings.exclude_small ? thr : 1)) continue;
      for (let i = r.a1; i < r.a2; i++) {
        const kind = wordKind(i);
        if (kind === "quote") { rep.dropped_quotes++; if (!settings.exclude_quotes) matchedUnion.add(i); }
        else if (kind === "reference") { rep.dropped_refs++; if (!settings.exclude_bibliography) matchedUnion.add(i); }
        else matchedUnion.add(i);
      }
    }
  });

  let n = 0;
  for (const i of matchedUnion) if (countable.has(i)) n++;
  rep.matched_words = n;
  rep.overall_percent = Math.round(1000 * n / denom) / 10;

  // highlights (skip overlaps: top source wins; respect exclusions)
  const keyOf = new Map(rep.sources.map(s => [s.name, s.key]));
  const seen = new Set();
  const highs = [];
  for (const m of rawMatches) {
    if (!keyOf.has(m.source_name)) continue;
    const skey = keyOf.get(m.source_name);
    for (const r of m.runs) {
      const span = r.a1 + "-" + r.a2;
      if (seen.has(span)) continue;
      seen.add(span);
      const mid = (r.a1 + r.a2) >> 1;
      const kind = wordKind(mid);
      if (kind === "quote" && settings.exclude_quotes) continue;
      if (kind === "reference" && settings.exclude_bibliography) continue;
      highs.push({
        start: tok.starts[r.a1], end: tok.ends[r.a2 - 1],
        source_key: skey, kind: kind === "quote" ? "quote-match" : "match",
      });
    }
  }
  highs.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  rep.highlights = highs;
  return rep;
}

function makeKindIndex(segments) {
  const bounds = segments.map(s => [s.start, s.end, s.kind]).sort((a, b) => a[0] - b[0]);
  return function kindOfChar(pos) {
    let lo = 0, hi = bounds.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const [s, e] = bounds[mid];
      if (e <= pos) lo = mid + 1;
      else if (s > pos) hi = mid;
      else return bounds[mid][2];
    }
    return "body";
  };
}

/* ---------------- phrase selection ---------------- */
export function selectSearchPhrases(tok, k = 8, count = 10) {
  const t = tok.tokens;
  if (t.length < k) return [];
  const freq = new Map();
  for (const w of t) freq.set(w, (freq.get(w) || 0) + 1);
  const total = t.length;
  const idf = new Map();
  for (const [w, c] of freq) idf.set(w, Math.log(1 + total / (1 + c)));
  const scored = [];
  for (let i = 0; i <= t.length - k; i++) {
    let nStop = 0, sum = 0;
    for (let j = i; j < i + k; j++) {
      if (STOPWORDS.has(t[j])) nStop++;
      sum += idf.get(t[j]);
    }
    if (nStop > k >> 1) continue;
    scored.push([sum / k, i]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  const picked = [], phrases = [];
  for (const [, i] of scored) {
    let clash = false;
    for (const p0 of picked) {
      let ov = 0;
      for (let x = i; x < i + k; x++) if (x >= p0 && x < p0 + k) ov++;
      if (ov >= k - 4) { clash = true; break; }
    }
    if (clash) continue;
    picked.push(i);
    phrases.push(t.slice(i, i + k).join(" "));
    if (phrases.length >= count) break;
  }
  return phrases;
}

/* ---------------- AI heuristic (indicative only) ---------------- */
const CONNECTIVES = new Set(("however moreover furthermore additionally consequently therefore " +
  "overall notably significantly comprehensive crucial pivotal delve underscore landscape " +
  "realm leverage foster robust seamless").split(" "));
const FIRST_PERSON = new Set(["i", "my", "me", "we", "our", "us"]);
const CONTRACTIONS = /\b\w+['\u2019](s|t|re|ve|ll|d|m)\b/gi;

export function aiIndicativeScore(raw, tokens) {
  const sentences = raw.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(s => s.length > 3);
  const paragraphs = raw.split("\n\n").map(p => p.trim()).filter(p => p.length > 40);
  if (sentences.length < 6 || tokens.length < 150)
    return { score: null, signals: {}, note: "Text too short for a meaningful AI estimate." };
  const lens = sentences.map(s => (s.match(/[A-Za-z0-9'\u2019-]+/g) || []).length).filter(x => x >= 2);
  const mean = lens.reduce((a, b) => a + b, 0) / lens.length;
  const std = Math.sqrt(lens.reduce((a, b) => a + (b - mean) ** 2, 0) / lens.length);
  const burstiness = mean ? std / mean : 0;
  const pLens = paragraphs.length ? paragraphs.map(p => (p.match(/[A-Za-z0-9'\u2019-]+/g) || []).length) : [mean];
  const pMean = pLens.reduce((a, b) => a + b, 0) / pLens.length;
  const pStd = pLens.length > 1 ? Math.sqrt(pLens.reduce((a, b) => a + (b - pMean) ** 2, 0) / pLens.length) : 0;
  const paraUniformity = pMean ? 1 - Math.min(1, pStd / pMean) : 0;
  const tl = tokens.length;
  const connRate = tokens.filter(t => CONNECTIVES.has(t)).length / tl * 1000;
  const fpRate = tokens.filter(t => FIRST_PERSON.has(t)).length / tl;
  const contr = (raw.match(CONTRACTIONS) || []).length / Math.max(1, sentences.length);
  const starts = sentences.map(s => (s.split(" ")[0] || "").toLowerCase()).filter(Boolean);
  const variety = starts.length ? new Set(starts).size / starts.length : 0;
  const cBurst = 1 - Math.min(1, burstiness / 0.75);
  const cUnif = paraUniformity;
  const cConn = Math.min(1, Math.max(0, (connRate - 6) / 18));
  const cPerson = 1 - Math.min(1, fpRate * 200);
  const cContr = 1 - Math.min(1, contr / 0.5);
  const cVari = 1 - Math.min(1, Math.max(0, (variety - 0.45) / 0.3));
  const score = Math.round(100 * (0.28 * cBurst + 0.22 * cUnif + 0.16 * cConn +
    0.14 * cPerson + 0.08 * cContr + 0.12 * cVari));
  return {
    score: Math.max(0, Math.min(100, score)),
    signals: {
      sentence_burstiness: +burstiness.toFixed(3),
      paragraph_uniformity: +paraUniformity.toFixed(3),
      connectives_per_1000: +connRate.toFixed(2),
      first_person_rate: +fpRate.toFixed(4),
      contractions_per_sentence: +contr.toFixed(3),
      sentence_start_variety: +variety.toFixed(3),
    },
    note: "Indicative heuristic, not a verified AI detector.",
  };
}

/* ---------------- OpenAlex abstract ---------------- */
export function openalexAbstract(inv) {
  if (!inv) return "";
  const positions = [];
  for (const [word, idxs] of Object.entries(inv)) for (const i of idxs) positions.push([i, word]);
  positions.sort((a, b) => a[0] - b[0]);
  return positions.map(p => p[1]).join(" ");
}
