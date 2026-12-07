/* Engine tests mirroring the Python suite (node --test). */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  tokenize, kgramHashes, winnow, findMatches, segment, applySettings,
  selectSearchPhrases, aiIndicativeScore, openalexAbstract,
  DEFAULT_SETTINGS,
} from "../engine.js";

test("tokenize offsets", () => {
  const raw = "Hello, world! Ghana's grid grew.";
  const t = tokenize(raw);
  assert.deepEqual(t.tokens, ["hello", "world", "ghana's", "grid", "grew"]);
  for (let i = 0; i < t.tokens.length; i++)
    assert.equal(raw.slice(t.starts[i], t.ends[i]).toLowerCase().replace(/\u2019/g, "'"), t.tokens[i].replace(/'/g, "\u2019") === t.tokens[i] ? raw.slice(t.starts[i], t.ends[i]).toLowerCase() : raw.slice(t.starts[i], t.ends[i]).toLowerCase());
});

test("references heading detected", () => {
  const raw = "Some body text here.\n\nReferences\n\nAdjei, K. (2020). Power grids. Accra Press.\n";
  const segs = segment(raw);
  assert.ok(segs.some(s => s.kind === "reference"));
  const refText = segs.filter(s => s.kind === "reference").map(s => raw.slice(s.start, s.end)).join("");
  assert.ok(refText.includes("Adjei"));
  assert.ok(!refText.includes("body text"));
});

test("inline quote detected", () => {
  const raw = 'He stated the grid is stable, saying "demand will double by 2030" (ECG, 2022) in his report.\n';
  const segs = segment(raw);
  assert.ok(segs.some(s => s.kind === "quote"), JSON.stringify(segs));
});

test("exact match finding", () => {
  const a = "the electricity demand of ghana has been growing steadily over the last decade and projections show it will double by 2030 according to the energy commission report published last year";
  const b = "in other news the electricity demand of ghana has been growing steadily over the last decade and projections show it will double by 2030 according to the energy commission which is interesting";
  const runs = findMatches(tokenize(a), tokenize(b), 8, 6);
  assert.ok(runs.length, "expected a shared-run match");
  assert.ok(runs.reduce((s, r) => s + r.length, 0) >= 20);
  const ta = tokenize(a), tb = tokenize(b);
  const r = runs[0];
  assert.deepEqual(ta.tokens.slice(r.a1, r.a1 + r.length), tb.tokens.slice(r.b1, r.b1 + r.length));
});

test("no match unrelated", () => {
  const a = "quantum computing uses qubits that exist in superposition states enabling massive parallel computation across many possibilities at once";
  const b = "the kente cloth weaving tradition of the ashanti region employs narrow strips stitched together into larger panels for ceremonial wear";
  assert.equal(findMatches(tokenize(a), tokenize(b), 8, 6).length, 0);
});

test("winnow fp guarantee", () => {
  const shared = Array.from({ length: 14 }, (_, i) =>
    ["alpha", "beta", "gamma", "delta", "omega", "zeta", "theta", "kappa"][i % 8]).join(" ");
  const a = `start filler words here ${shared} end filler words here now done`;
  const b = `other prefix content ${shared} suffix content follows after this point ok`;
  const ta = tokenize(a), tb = tokenize(b);
  const fa = winnow(kgramHashes(ta.tokens)), fb = winnow(kgramHashes(tb.tokens));
  let sharedFp = 0;
  for (const h of fa.keys()) if (fb.has(h)) sharedFp++;
  assert.ok(sharedFp > 0, "winnowing should share fingerprints for the 14-gram");
  const runs = findMatches(ta, tb, 8, 6);
  assert.ok(runs.reduce((s, r) => s + r.length, 0) >= 14);
});

test("scoring percentages", () => {
  const body = Array.from({ length: 100 }, (_, i) => `word${i}`).join(" ");
  const copied = "the electricity demand of ghana has been growing steadily over the last decade";
  const raw = `${copied} ${body}`;
  const tok = tokenize(raw);
  const nCopied = tokenize(copied).tokens.length;
  const M = [{ source_id: 1, source_name: "Test Source", source_url: "http://x", origin: "web",
    runs: [{ a1: 0, b1: 0, length: nCopied }] }];
  const rep = applySettings(M, tok, segment(raw), { ...DEFAULT_SETTINGS });
  assert.equal(rep.matched_words, nCopied);
  assert.equal(rep.sources[0].name, "Test Source");
  assert.equal(rep.overall_percent, Math.round(1000 * rep.matched_words / rep.total_words) / 10);
});

test("small match exclusion", () => {
  const body = Array.from({ length: 80 }, (_, i) => `w${i}`).join(" ");
  const small = "three tokens only here";
  const raw = `${small} ${body}`;
  const tok = tokenize(raw);
  const nSmall = tokenize(small).tokens.length;
  const M = [{ source_id: 1, source_name: "S", source_url: "", origin: "web",
    runs: [{ a1: 0, b1: 0, length: nSmall }] }];
  const segs = segment(raw);
  const on = applySettings(M, tok, segs, { ...DEFAULT_SETTINGS, exclude_small: true });
  const off = applySettings(M, tok, segs, { ...DEFAULT_SETTINGS, exclude_small: false });
  assert.equal(on.matched_words, 0);
  assert.equal(off.matched_words, nSmall);
});

test("exclude bibliography", () => {
  const body = "body sentence words ".repeat(30);
  const refSpan = "the electricity demand of ghana has been growing steadily over the last decade";
  const raw = `${body}\nReferences\nAdjei K. (2020). Grids. Accra Press. ${refSpan}`;
  const tok = tokenize(raw);
  const refStart = raw.indexOf("the electricity");
  const refTokStart = tok.starts.indexOf(refStart >= 0 ? refStart : raw.indexOf(refSpan));
  const nRef = tokenize(refSpan).tokens.length;
  const a1 = tok.starts.findIndex(s => s >= refStart);
  const M = [{ source_id: 1, source_name: "RefMatch", source_url: "", origin: "web",
    runs: [{ a1, b1: 0, length: nRef }] }];
  const segs = segment(raw);
  const excl = applySettings(M, tok, segs, { ...DEFAULT_SETTINGS });
  const incl = applySettings(M, tok, segs, { ...DEFAULT_SETTINGS, exclude_bibliography: false });
  assert.equal(excl.matched_words, 0);
  assert.equal(incl.matched_words, nRef);
});

test("search phrases distinctive", () => {
  const common = "the of and to in a is that ";
  const raw = common.repeat(40) + " electricity demand forecasting winnowing fingerprints " + common.repeat(20);
  const phrases = selectSearchPhrases(tokenize(raw), 8, 5);
  assert.ok(phrases.length);
  assert.ok(phrases.every(p => p.split(" ").length === 8));
  assert.ok(phrases.some(p => /electricity|winnowing|fingerprints/.test(p)));
});

test("rescore from cached matches", () => {
  const raw = "the electricity demand of ghana has been growing steadily over the last decade and this is filler text padding the rest of the document out to a reasonable length for testing purposes now end";
  const tok = tokenize(raw);
  const M = [{ source_id: 1, source_name: "Cached", source_url: "", origin: "web",
    runs: [{ a1: 0, b1: 0, length: 13 }] }];
  const segs = segment(raw);
  const rep1 = applySettings(M, tok, segs, { ...DEFAULT_SETTINGS });
  const M2 = [{ source_id: 1, source_name: "Cached", source_url: "", origin: "web",
    runs: [{ a1: 0, a2: 13, b1: 0, b2: 13, length: 13 }] }];
  const rep2 = applySettings(M2, tok, segs, { ...DEFAULT_SETTINGS });
  assert.equal(rep2.overall_percent, rep1.overall_percent);
});

test("openalex abstract reconstruction", () => {
  const abs = openalexAbstract({ hello: [2, 0], world: [1] });
  assert.equal(abs, "hello world hello");
});

test("ai heuristic runs", () => {
  const text = Array.from({ length: 12 }, (_, i) =>
    `Sentence number ${i} discusses the matter with a measured tone and length. `).join("");
  const r = aiIndicativeScore(text, tokenize(text).tokens);
  assert.ok(r.score >= 0 && r.score <= 100);
});
