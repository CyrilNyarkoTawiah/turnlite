/* TurnLite PWA: scan UI, report, corpus (IndexedDB), history, settings.
   Everything runs in your browser; documents never leave this device except
   short search phrases sent to OpenAlex/Semantic Scholar/Serper. */
import {
  tokenize, segment, findMatches, applySettings, selectSearchPhrases,
  aiIndicativeScore, openalexAbstract, DEFAULT_SETTINGS, PALETTE,
} from "./engine.js";
import { db } from "./db.js";
import { parseFile } from "./parse.js";

const $view = document.getElementById("view");
const $nav = document.getElementById("nav");
const $drawer = document.getElementById("drawer");
const $drawerInner = document.getElementById("drawer-inner");
const $toast = document.getElementById("toast");
const APP_VERSION = "1.0.0";

const state = { scanMode: "paste", lastReport: null, settings: loadSettings() };

function loadSettings() {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem("turnlite_settings") || "{}") }; }
  catch { return { ...DEFAULT_SETTINGS }; }
}
function saveSettings() { localStorage.setItem("turnlite_settings", JSON.stringify(state.settings)); }
function serperKey() { return localStorage.getItem("turnlite_serper") || ""; }

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
}
function toast(msg, ms = 3500) {
  $toast.textContent = msg; $toast.classList.remove("hidden");
  clearTimeout(toast._t); toast._t = setTimeout(() => $toast.classList.add("hidden"), ms);
}
function fmtDate(ts) { return new Date(ts).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }); }
function aiChip(ai) {
  if (!ai || ai.score == null) return `<span class="chip">AI: n/a</span>`;
  const cls = ai.score >= 70 ? "chip-ai-high" : ai.score >= 40 ? "chip-ai-mid" : "chip-ai-low";
  return `<span class="chip ${cls}" title="${esc(ai.note || "")}">AI-polish (indicative): ${ai.score}%</span>`;
}
function donut(pct) {
  const R = 52, C = 2 * Math.PI * R;
  const col = pct >= 50 ? "#dc2626" : pct >= 25 ? "#d97706" : pct >= 10 ? "#f59e0b" : "#16a34a";
  return `<svg class="donut" viewBox="0 0 132 132">
    <circle cx="66" cy="66" r="${R}" fill="none" stroke="#eceef5" stroke-width="13"/>
    <circle cx="66" cy="66" r="${R}" fill="none" stroke="${col}" stroke-width="13"
      stroke-linecap="round" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - pct / 100)}"
      transform="rotate(-90 66 66)"/></svg>`;
}
function setupDropzone(el, onFiles) {
  if (!el) return;
  ["dragenter", "dragover"].forEach(ev =>
    el.addEventListener(ev, e => { e.preventDefault(); el.classList.add("drag"); }));
  ["dragleave", "drop"].forEach(ev =>
    el.addEventListener(ev, e => { e.preventDefault(); el.classList.remove("drag"); }));
  el.addEventListener("drop", e => onFiles([...(e.dataTransfer?.files || [])]));
}

/* ---------------- nav + router ---------------- */
const NAV = [["#/", "Scan"], ["#/history", "History"], ["#/corpus", "My Papers"], ["#/settings", "Settings"]];
function renderNav() {
  $nav.innerHTML = NAV.map(([h, label]) =>
    `<a href="${h}" class="${location.hash === h || (h === "#/" && !location.hash) ? "active" : ""}">${label}</a>`).join("");
}
window.addEventListener("hashchange", route);

async function route() {
  renderNav();
  $drawer.classList.add("hidden");
  const hash = location.hash || "#/";
  if (hash.startsWith("#/report/")) {
    const id = +hash.split("/")[2];
    try {
      const scan = await db.getScan(id);
      if (!scan) throw new Error("not found");
      state.lastReport = scan;
      renderReport();
    } catch {
      $view.innerHTML = `<div class="card empty">Could not load scan ${id}. <a href="#/history" class="link">Back to history</a></div>`;
    }
  } else if (hash === "#/corpus") { renderCorpus(); await loadCorpus(); }
  else if (hash === "#/history") { renderHistory(); await loadScans(); }
  else if (hash === "#/settings") { renderSettings(); }
  else renderScan();
}

/* ================================================================ SCAN */
function renderScan() {
  $view.innerHTML = `
  <h1>Check a document</h1>
  <p class="sub">Paste or drop your draft. The full engine runs in your browser: 8-word k-grams + winnowing, matched against your saved papers and academic sources on the web.</p>
  <div class="card">
    <div class="row" style="margin-bottom:14px">
      <div class="seg" id="mode-seg">
        <button data-mode="paste" class="active">Paste text</button>
        <button data-mode="file">File</button>
      </div>
      <label class="switch"><input type="checkbox" id="check-web" checked> Check web sources</label>
    </div>
    <div id="mode-paste"><textarea id="text-input" placeholder="Paste your draft here (include your references section; TurnLite handles it)"></textarea></div>
    <div id="mode-file" class="hidden">
      <input type="file" id="file-input" accept=".docx,.pdf,.txt,.md" style="margin-bottom:8px">
      <div class="sub" style="margin:0">Supported: .docx, .pdf, .txt, .md</div>
    </div>
    <div class="dropzone">Drop a .docx / .pdf / .txt file anywhere on this card to load it</div>
    <div class="row" style="margin-top:16px">
      <button class="btn" id="scan-btn">Run scan</button>
    </div>
    <div class="progress-line hidden" id="scan-progress"></div>
  </div>`;
  const seg = document.getElementById("mode-seg");
  seg.addEventListener("click", e => {
    const b = e.target.closest("button"); if (!b) return;
    state.scanMode = b.dataset.mode;
    seg.querySelectorAll("button").forEach(x => x.classList.toggle("active", x === b));
    document.getElementById("mode-paste").classList.toggle("hidden", state.scanMode !== "paste");
    document.getElementById("mode-file").classList.toggle("hidden", state.scanMode !== "file");
  });
  const card = document.querySelector(".card");
  setupDropzone(card, async files => {
    if (!files.length) return;
    const f = files.find(x => /\.(docx|pdf|txt|md)$/i.test(x.name));
    if (!f) return toast("Drop a .docx, .pdf, .txt or .md file.");
    const dt = new DataTransfer(); dt.items.add(f);
    document.getElementById("file-input").files = dt.files;
    state.scanMode = "file";
    seg.querySelectorAll("button").forEach(x => x.classList.toggle("active", x.dataset.mode === "file"));
    document.getElementById("mode-paste").classList.add("hidden");
    document.getElementById("mode-file").classList.remove("hidden");
    document.querySelector("#mode-file .sub").textContent = "Loaded: " + f.name + ", press Run scan";
    toast("Loaded " + f.name);
  });
  document.getElementById("scan-btn").addEventListener("click", runScan);
}

async function runScan() {
  const btn = document.getElementById("scan-btn");
  const prog = document.getElementById("scan-progress");
  btn.disabled = true;
  prog.classList.remove("hidden");
  const say = m => { prog.textContent = m; };
  try {
    let raw, title;
    if (state.scanMode === "file") {
      const f = document.getElementById("file-input").files[0];
      if (!f) throw new Error("Choose a file first.");
      say("Reading " + f.name);
      raw = await parseFile(f);
      title = f.name.replace(/\.[^.]+$/, "");
    } else {
      raw = document.getElementById("text-input").value;
      if (!raw.trim()) throw new Error("Paste some text first.");
      title = (raw.trim().split("\n")[0] || "Pasted text").slice(0, 80);
    }
    const tok = tokenize(raw);
    if (tok.tokens.length < 60) throw new Error("Document too short to scan (need 60+ words).");
    say("Tokenized " + tok.tokens.length + " words");

    const segments = segment(raw);
    const settings = { ...state.settings };
    const rawMatches = [];
    const notes = [];

    /* corpus */
    const corpus = await db.listCorpus();
    say("Matching " + corpus.length + " saved papers");
    for (const doc of corpus) {
      const ctok = { tokens: doc.tokens };
      const runs = findMatches(tok, ctok, settings.k, settings.min_run);
      if (runs.length) rawMatches.push({ source_id: doc.id, source_name: doc.name, source_url: "", origin: "corpus", runs, source_text: doc.text });
    }

    /* web */
    if (document.getElementById("check-web").checked) {
      const phrases = selectSearchPhrases(tok, settings.k, settings.web_queries);
      if (!phrases.length) notes.push("Document too short to pick search phrases.");
      else {
        say("Searching academic sources with " + phrases.length + " phrases");
        const cands = await searchWeb(phrases, settings.max_sources_per_query, say);
        say("Matching " + cands.length + " candidate sources");
        let idx = 0;
        for (const c of cands) {
          if (!c.text || c.text.trim().length < 300) continue;
          const runs = findMatches(tok, tokenize(c.text), settings.k, settings.min_run);
          if (!runs.length) continue;
          const total = runs.reduce((s, r) => s + r.length, 0);
          if (total < settings.min_run) continue;
          rawMatches.push({ source_id: 1e7 + idx++, source_name: (c.name || c.url).slice(0, 120), source_url: c.url, origin: "web", runs, source_text: c.text });
        }
        notes.push(...searchNotes);
      }
    }

    say("Scoring report");
    const rep = applySettings(rawMatches, tok, segments, settings);
    rep.notes.push(...notes);
    const ai = aiIndicativeScore(raw, tok.tokens);
    const id = await db.saveScan({
      title, created_at: Date.now(), raw_text: raw, tokens: tok.tokens,
      starts: tok.starts, ends: tok.ends, raw_matches: rawMatches,
      report: rep, settings, ai, overall: rep.overall_percent,
    });
    state.lastReport = { id, title, created_at: Date.now(), raw_text: raw, raw_matches: rawMatches, report: rep, settings, ai, overall: rep.overall_percent };
    location.hash = "#/report/" + id;
  } catch (e) {
    toast("Scan failed: " + e.message);
    prog.classList.add("hidden");
  } finally { btn.disabled = false; }
}

const searchNotes = [];
async function searchWeb(phrases, maxPer, say) {
  searchNotes.length = 0;
  const out = [];
  const seen = new Set();
  const key = serperKey();
  let s2Skipped = false;
  for (let p = 0; p < phrases.length; p++) {
    if (p > 0) await new Promise(r => setTimeout(r, 700));
    say(`Searching (${p + 1}/${phrases.length})`);
    const q = `"${phrases[p]}"`;
    const calls = [];
    if (key) calls.push(serperSearch(q, maxPer));
    calls.push(openalexSearch(q, maxPer));
    if (!s2Skipped) calls.push(s2Search(q, maxPer));
    const results = await Promise.allSettled(calls);
    for (const r of results) {
      if (!r.ok) {
        if (String(r.reason).includes("S2_RATE")) s2Skipped = true;
        continue;
      }
      for (const c of r.value) {
        const u = (c.url || "").split("#")[0];
        if (!u || seen.has(u)) continue;
        seen.add(u);
        out.push(c);
      }
    }
  }
  return out;
}

async function openalexSearch(q, n) {
  const r = await fetch(`https://api.openalex.org/works?search=${encodeURIComponent(q)}&per-page=${n}&mailto=turnlite-user@example.com`);
  if (r.status === 429) throw new Error("OA_RATE");
  if (!r.ok) throw new Error("openalex " + r.status);
  const data = await r.json();
  return (data.results || [])
    .map(w => ({ url: w.doi || w.id || "", name: w.display_name || "OpenAlex work", text: openalexAbstract(w.abstract_inverted_index) }))
    .filter(c => c.text.split(" ").length >= 40);
}

async function s2Search(q, n) {
  const r = await fetch(`https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(q)}&limit=${n}&fields=title,abstract,url`);
  if (r.status === 429) throw new Error("S2_RATE");
  if (!r.ok) throw new Error("s2 " + r.status);
  const data = await r.json();
  return (data.data || [])
    .filter(p => p.abstract)
    .map(p => ({ url: p.url || "s2:" + p.paperId, name: p.title || "Paper", text: p.abstract }));
}

async function serperSearch(q, n) {
  const r = await fetch("https://google.serper.dev/search", {
    method: "POST",
    headers: { "X-API-KEY": serperKey(), "Content-Type": "application/json" },
    body: JSON.stringify({ q, num: Math.max(n, 5) }),
  });
  if (!r.ok) throw new Error("serper " + r.status);
  const data = await r.json();
  return (data.organic || []).slice(0, n).map(o => ({ url: o.link, name: o.title || "", text: "" }));
}

/* ================================================================ REPORT */
function renderReport() {
  const d = state.lastReport;
  const rep = d.report;
  const srcCards = rep.sources.map(s => `
    <div class="src-card" data-key="${s.key}">
      <div class="src-color" style="background:${s.color}"></div>
      <div style="min-width:0">
        <div class="src-name">${esc(s.name)}</div>
        <div class="src-meta">${s.origin === "web" ? "Web" : "My papers"} · ${s.matched_words} words
          ${s.url && s.url.startsWith("http") ? ` · <a class="link" href="${esc(s.url)}" target="_blank" rel="noopener">open source</a>` : ""}</div>
      </div>
      <div class="src-pct" style="color:${s.color}">${s.percent}%</div>
    </div>`).join("");

  const settings = d.settings || {};
  $view.innerHTML = `
  <div class="card">
    <div class="report-head">
      <div class="donut-wrap">
        ${donut(rep.overall_percent)}
        <div class="donut-num" style="color:${rep.overall_percent >= 25 ? "#dc2626" : rep.overall_percent >= 10 ? "#d97706" : "#16a34a"}">${rep.overall_percent}%</div>
        <div class="donut-cap">similarity<br>index</div>
      </div>
      <div class="stats">
        <div class="stat"><b>${rep.total_words.toLocaleString()}</b><span>total words</span></div>
        <div class="stat"><b>${rep.matched_words.toLocaleString()}</b><span>matched words</span></div>
        <div class="stat"><b>${rep.sources.length}</b><span>sources</span></div>
        <div class="stat"><b>${rep.dropped_small || 0}</b><span>dropped (small match)</span></div>
      </div>
      <div style="margin-left:auto">${aiChip(d.ai)}</div>
    </div>
  </div>

  <div class="card">
    <h2>Match overview</h2>
    <div class="filters">
      <label class="switch"><input type="checkbox" id="f-quotes" ${settings.exclude_quotes ? "checked" : ""}> Exclude quotes</label>
      <label class="switch"><input type="checkbox" id="f-bib" ${settings.exclude_bibliography ? "checked" : ""}> Exclude bibliography</label>
      <label class="switch"><input type="checkbox" id="f-small" ${settings.exclude_small ? "checked" : ""}> Exclude small matches</label>
      <input type="number" id="f-small-n" value="${settings.small_match_words ?? 8}" min="0" max="50" style="width:64px" title="small match threshold (words)">
      <button class="btn btn-ghost" id="rescore-btn">Re-score</button>
    </div>
    <div class="sub" style="margin:8px 0 14px">Parameters apply instantly; matches are cached on this device.</div>
    ${srcCards || `<div class="empty">No matching sources found. Your text looks original against the checked sources.</div>`}
  </div>

  <div class="card">
    <h2>Document view</h2>
    <div class="doc-view" id="doc-view">${renderDoc(d)}</div>
    <div class="sub" style="margin-top:10px">Tap a highlight to compare it side by side with the source.</div>
  </div>

  ${rep.notes && rep.notes.length ? `<div class="notes">${esc(rep.notes.join("\n"))}</div>` : ""}`;

  document.querySelectorAll(".src-card").forEach(el =>
    el.addEventListener("click", e => {
      if (e.target.tagName === "A") return;
      openCompare(+el.dataset.key, null);
    }));
  document.getElementById("rescore-btn").addEventListener("click", rescore);
  document.getElementById("doc-view").addEventListener("click", e => {
    const m = e.target.closest("mark[data-key]");
    if (m) openCompare(+m.dataset.key, +m.dataset.start);
  });
}

function renderDoc(d) {
  const raw = d.raw_text, rep = d.report;
  const spans = (rep.highlights || []).slice().sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const colorOf = k => (rep.sources.find(s => s.key === k) || {}).color || "#999";
  let html = "", pos = 0;
  const covered = new Set();
  for (const h of spans) {
    if (h.start < pos) continue;
    let ok = true;
    for (let i = h.start; i < h.end; i++) if (covered.has(i)) { ok = false; break; }
    if (!ok) continue;
    for (let i = h.start; i < h.end; i++) covered.add(i);
    html += esc(raw.slice(pos, h.start));
    html += `<mark data-key="${h.source_key}" data-start="${h.start}" style="background:${colorOf(h.source_key)}55;border-bottom:2px solid ${colorOf(h.source_key)}">${esc(raw.slice(h.start, h.end))}</mark>`;
    pos = h.end;
  }
  html += esc(raw.slice(pos));
  return html;
}

function rescore() {
  const d = state.lastReport;
  const merged = { ...state.settings };
  merged.exclude_quotes = document.getElementById("f-quotes").checked;
  merged.exclude_bibliography = document.getElementById("f-bib").checked;
  merged.exclude_small = document.getElementById("f-small").checked;
  merged.small_match_words = +document.getElementById("f-small-n").value || 0;
  state.settings = merged; saveSettings();
  const tok = { tokens: d.tokens, starts: d.starts, ends: d.ends };
  const rep = applySettings(d.raw_matches, tok, segment(d.raw_text), merged);
  d.report = rep; d.settings = merged; d.overall = rep.overall_percent;
  db.saveScan({ ...d, id: d.id });
  renderReport();
  toast("Re-scored with new parameters.");
}

function openCompare(sourceKey, nearStart) {
  const d = state.lastReport;
  const rep = d.report;
  const src = rep.sources.find(s => s.key === sourceKey);
  const rm = (d.raw_matches || []).find(m => m.source_name === src.name);
  if (!src || !rm) return;
  const starts = d.starts || [], ends = d.ends || [];
  const eff = new Set((src.runs || []).map(r => r.a1 + "-" + r.a2));
  let runs = rm.runs.filter(r => eff.has(r.a1 + "-" + (r.a1 + r.length)));
  runs = nearStart != null
    ? runs.slice().sort((a, b) => Math.abs(a.a1 * 4 - nearStart) - Math.abs(b.a1 * 4 - nearStart)).slice(0, 3)
    : runs.slice(0, 6);
  const rows = runs.map(r => {
    const aTxt = starts.length ? d.raw_text.slice(starts[r.a1] ?? 0, ends[r.a1 + r.length - 1] ?? 0) : "(offsets unavailable)";
    const stok = rm.source_text ? tokenize(rm.source_text) : null;
    const bTxt = stok ? rm.source_text.slice(stok.starts[r.b1] ?? 0, stok.ends[r.b1 + r.length - 1] ?? 0) : "(source text not available)";
    const urlLine = src.url && src.url.startsWith("http") ? `<div style="font-size:12px;margin-bottom:6px"><a class="link" href="${esc(src.url)}" target="_blank" rel="noopener">${esc(src.url)}</a></div>` : "";
    return `${urlLine}
    <div class="compare">
      <div><div class="pane-label">Your document (${r.length} words)</div><div class="pane">${esc(aTxt)}</div></div>
      <div><div class="pane-label">Source: ${esc(src.name)}</div><div class="pane" style="background:${src.color}14">${esc(bTxt)}</div></div>
    </div><hr style="border:none;border-top:1px solid var(--line);margin:16px 0">`;
  }).join("");
  $drawerInner.innerHTML = `
    <button class="drawer-close" id="drawer-x">✕</button>
    <div class="row" style="gap:10px;margin-bottom:14px">
      <div class="src-color" style="background:${src.color}"></div>
      <div><b>${esc(src.name)}</b><div class="src-meta">${src.percent}% · ${src.matched_words} words</div></div>
    </div>
    ${rows || `<div class="empty">No matches remain for this source under the current filters.</div>`}`;
  $drawer.classList.remove("hidden");
  document.getElementById("drawer-x").onclick = () => $drawer.classList.add("hidden");
}
document.addEventListener("keydown", e => { if (e.key === "Escape") $drawer.classList.add("hidden"); });

/* ================================================================ CORPUS */
function renderCorpus() {
  $view.innerHTML = `
  <h1>My papers</h1>
  <p class="sub">Your own past work, stored in this device's browser. Every scan checks against these.</p>
  <div class="card" id="corpus-drop-card">
    <h2>Add papers</h2>
    <div class="dropzone">Drop .docx / .pdf / .txt files here, or browse below</div>
    <div class="row" style="margin-top:12px">
      <input type="file" id="corpus-file" accept=".docx,.pdf,.txt,.md" multiple>
      <button class="btn" id="corpus-add">Add files</button>
    </div>
  </div>
  <div class="card"><table class="list" id="corpus-table"></table></div>`;
  const card = document.getElementById("corpus-drop-card");
  setupDropzone(card, files => uploadCorpusFiles(files.filter(f => /\.(docx|pdf|txt|md)$/i.test(f.name))));
  document.getElementById("corpus-add").addEventListener("click", async () => {
    const input = document.getElementById("corpus-file");
    if (!input.files.length) return toast("Choose files first.");
    uploadCorpusFiles([...input.files]);
  });
}

async function uploadCorpusFiles(files) {
  let added = 0, failed = 0;
  for (const f of files) {
    try {
      const raw = await parseFile(f);
      const tok = tokenize(raw);
      if (tok.tokens.length < 60) throw new Error("too short (need 60+ words)");
      await db.addCorpus(f.name, raw, tok.tokens);
      added++;
    } catch (e) { failed++; toast(`${f.name}: ${e.message}`); }
  }
  if (added) toast(`Added ${added} file(s) to your papers.`);
  else if (failed) toast(`No files added (${failed} failed).`);
  loadCorpus();
}

async function loadCorpus() {
  const docs = await db.listCorpus();
  const t = document.getElementById("corpus-table");
  if (!t) return;
  t.innerHTML = docs.length
    ? `<tr><th>Name</th><th>Added</th><th>Words</th><th></th></tr>` +
      docs.map(c => `<tr>
        <td>${esc(c.name)}</td><td>${fmtDate(c.added_at)}</td><td>${c.tokens.length.toLocaleString()}</td>
        <td><button class="btn-danger" data-del="${c.id}">Remove</button></td></tr>`).join("")
    : `<tr><td class="empty">No papers yet — add some to build your archive.</td></tr>`;
  t.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", async () => {
    await db.deleteCorpus(+b.dataset.del); loadCorpus(); toast("Removed.");
  }));
}

/* ================================================================ HISTORY */
function renderHistory() {
  $view.innerHTML = `
  <h1>History</h1>
  <p class="sub">Scans saved on this device.</p>
  <div class="card"><table class="list" id="scans-table"></table></div>`;
}
async function loadScans() {
  const scans = await db.listScans();
  const t = document.getElementById("scans-table");
  if (!t) return;
  t.innerHTML = scans.length
    ? `<tr><th>Document</th><th>Scanned</th><th>Similarity</th><th></th></tr>` +
      scans.map(s => `<tr>
        <td><a href="#/report/${s.id}">${esc(s.title)}</a></td>
        <td>${fmtDate(s.created_at)}</td>
        <td><b style="color:${s.overall >= 25 ? "#dc2626" : s.overall >= 10 ? "#d97706" : "#16a34a"}">${s.overall}%</b></td>
        <td><button class="btn-danger" data-del="${s.id}">Delete</button></td></tr>`).join("")
    : `<tr><td class="empty">No scans yet.</td></tr>`;
  t.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", async () => {
    await db.deleteScan(+b.dataset.del); loadScans(); toast("Deleted.");
  }));
}

/* ================================================================ SETTINGS */
function renderSettings() {
  const s = state.settings;
  $view.innerHTML = `
  <h1>Settings</h1>
  <p class="sub">Stored in this browser only.</p>
  <div class="card">
    <h2>Web search (optional)</h2>
    <div class="field">
      <label>Serper API key: free tier at serper.dev (2,500 searches). Without it, TurnLite uses keyless academic sources: OpenAlex and Semantic Scholar.</label>
      <input type="password" id="serper-key" placeholder="${serperKey() ? "key saved (type to replace)" : "paste key here"}">
    </div>
    <div class="sub" style="margin:0">Your key stays in this browser. Note: with a key, Serper finds pages but browsers cannot read most sites directly (CORS), so matches come from the academic sources either way.</div>
  </div>
  <div class="card">
    <h2>Matching parameters</h2>
    <div class="grid3">
      <div class="field"><label>k-gram size (tokens)</label><input type="number" id="s-k" min="5" max="14" value="${s.k}"></div>
      <div class="field"><label>Winnowing window w</label><input type="number" id="s-w" min="2" max="10" value="${s.w}"></div>
      <div class="field"><label>Min match length (tokens)</label><input type="number" id="s-minrun" min="4" max="30" value="${s.min_run}"></div>
      <div class="field"><label>Small-match threshold (words)</label><input type="number" id="s-small" min="0" max="50" value="${s.small_match_words}"></div>
      <div class="field"><label>Search phrases per scan</label><input type="number" id="s-queries" min="4" max="30" value="${s.web_queries}"></div>
      <div class="field"><label>Sources kept per query</label><input type="number" id="s-maxsrc" min="1" max="6" value="${s.max_sources_per_query}"></div>
    </div>
    <div class="row">
      <label class="switch"><input type="checkbox" id="s-quotes" ${s.exclude_quotes ? "checked" : ""}> Exclude quotes</label>
      <label class="switch"><input type="checkbox" id="s-bib" ${s.exclude_bibliography ? "checked" : ""}> Exclude bibliography</label>
      <label class="switch"><input type="checkbox" id="s-smallon" ${s.exclude_small ? "checked" : ""}> Exclude small matches</label>
    </div>
    <div class="row" style="margin-top:16px">
      <button class="btn" id="save-settings">Save settings</button>
      <button class="btn btn-danger" id="wipe-data">Delete all local data</button>
    </div>
  </div>`;
  document.getElementById("save-settings").addEventListener("click", () => {
    const key = document.getElementById("serper-key").value.trim();
    if (key) localStorage.setItem("turnlite_serper", key);
    state.settings = {
      ...s,
      k: +document.getElementById("s-k").value,
      w: +document.getElementById("s-w").value,
      min_run: +document.getElementById("s-minrun").value,
      small_match_words: +document.getElementById("s-small").value,
      web_queries: +document.getElementById("s-queries").value,
      max_sources_per_query: +document.getElementById("s-maxsrc").value,
      exclude_quotes: document.getElementById("s-quotes").checked,
      exclude_bibliography: document.getElementById("s-bib").checked,
      exclude_small: document.getElementById("s-smallon").checked,
    };
    saveSettings(); toast("Settings saved.");
  });
  document.getElementById("wipe-data").addEventListener("click", async () => {
    localStorage.clear();
    for (const s of await db.listCorpus()) await db.deleteCorpus(s.id);
    for (const s of await db.listScans()) await db.deleteScan(s.id);
    toast("All local data deleted.");
  });
}

/* ---------------- boot + PWA ---------------- */
route();

let installEvt = null;
window.addEventListener("beforeinstallprompt", e => {
  e.preventDefault(); installEvt = e;
  const btn = document.getElementById("install-btn");
  if (btn) btn.classList.remove("hidden");
});
document.getElementById("install-btn").addEventListener("click", async () => {
  if (installEvt) { installEvt.prompt(); installEvt = null; }
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
