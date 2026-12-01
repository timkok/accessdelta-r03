#!/usr/bin/env node
/* AccessDelta daily watcher — rule-based, 0 model tokens.
 * Coverage window: from the last COMPLETE check cutoff to now. A run with any failed source is "partial":
 * verified results are kept, gaps are recorded, and last_complete_cutoff is NOT advanced.
 * First capture of a source only records a baseline (never news). Identical content is skipped with no review.
 * Changed files: extract text, diff lines against the cached copy, and queue only the changed lines as "待核实".
 *
 * Gap recovery (R03): failed sources are kept in state.open_gaps with the window they missed. `--only-gaps` re-checks only those
 * sources from their gap start; when every gap is closed, last_complete_cutoff moves to the cutoff of the partial run (never past it).
 *
 * Usage: node pipeline/watch.js [--root <dataDir>] [--now <ISO>] [--override <id>=<url>] [--trigger manual|schedule|test] [--only-gaps]
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const core = require('../lib/core.js');
const P = require('./ingest.js');

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const ROOT = path.resolve(arg('--root', path.join(__dirname, '..', '..', 'data')));
const NOW = arg('--now', new Date().toISOString());
const TRIGGER = arg('--trigger', 'manual');
const ONLY_GAPS = args.includes('--only-gaps');
const OVERRIDES = Object.fromEntries(args.flatMap((a, i) => (a === '--override' ? [args[i + 1].split(/=(.*)/s).slice(0, 2)] : [])));
const WL = JSON.parse(fs.readFileSync(path.join(__dirname, 'watchlist.json'), 'utf8'));
const STATE_PATH = path.join(ROOT, 'watch-state.json');
const CACHE = path.join(ROOT, 'watch-cache');
const UA = 'AccessDelta-watch/1.0 (public-source monitor)';
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const rel = new RegExp(WL.relevance_regex, 'i'), excl = new RegExp(WL.exclude_regex, 'i');

async function get(url, asBuffer) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 30000);
  try {
    const r = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*' }, signal: ctl.signal, redirect: 'follow' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return asBuffer ? Buffer.from(await r.arrayBuffer()) : await r.text();
  } finally { clearTimeout(t); }
}
function textOf(buf, url) {
  const isPdf = buf.slice(0, 5).toString() === '%PDF-' || /\.pdf($|\?)/i.test(url);
  if (isPdf) {
    const tmp = path.join(CACHE, `.tmp-${process.pid}.pdf`);
    fs.writeFileSync(tmp, buf);
    try { return execFileSync('pdftotext', ['-layout', tmp, '-'], { encoding: 'utf8', maxBuffer: 64 << 20 }); }
    catch (e) { return null; } finally { fs.rmSync(tmp, { force: true }); }
  }
  return buf.toString('utf8').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, '\n')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}
function lineDiff(oldT, newT) {
  const a = new Set(oldT.split('\n')), b = new Set(newT.split('\n'));
  return { added: [...b].filter((l) => !a.has(l)), removed: [...a].filter((l) => !b.has(l)) };
}

function frEventFromDoc(d, viaInspection) {
  const status = /Proposed/i.test(d.type) ? 'proposed' : /Rule/i.test(d.type) ? 'final' : 'announced';
  const key = `fr-${d.document_number}`;
  const dates = [];
  if (d.publication_date) dates.push({ kind: 'published', date: d.publication_date, label: `Federal Register 刊登（${d.document_number}）`, source_keys: [key] });
  if (d.effective_on) dates.push({ kind: 'effective', date: d.effective_on, label: '生效日（Federal Register）', status, source_keys: [key] });
  if (d.comments_close_on) dates.push({ kind: 'comment_close', date: d.comments_close_on, label: '意见截止（Federal Register）', status, source_keys: [key] });
  const changeDate = viaInspection ? core.etDate(d.filed_at) : d.publication_date;
  return {
    source: { key, url: d.html_url, publisher: `Federal Register（${(d.agencies || []).map((a) => a.name || a.raw_name).filter(Boolean).join('、')}）`, title: d.title, doc_type: 'official',
      pub_date: changeDate, access: 'read', locator: d.citation ? `${d.citation}；DATES 段` : `文件号 ${d.document_number}` },
    event: {
      key, title: `［自动发现·待核实影响］${d.title}`, summary: d.abstract || d.title,
      event_date: { date: changeDate, kind: viaInspection ? 'announced' : 'published' },
      policy_status: status, evidence: 'B', impact: 2, auto: true,
      topics: ['自动发现'], channels: [], audiences: ['政府事务/政策'], companies: [], products: [], payers: [],
      key_dates: dates,
      changes: [{ key: 'found', date: changeDate, type: 'pending', published_at: viaInspection ? d.filed_at : undefined,
        summary: `${viaInspection ? '公开查阅（filed ' + d.filed_at + '）' : 'Federal Register 刊登'}：${d.type}。规则筛选判定与药品商业相关，影响未经人工核实。`, source_keys: [key], changes_judgment: false }],
      claims: [{ key: 'c1', text: d.abstract ? d.abstract.slice(0, 400) : d.title, kind: 'fact', source_keys: [key], locator: d.citation || d.document_number }],
      analysis: { fact: d.title, prior: '未自动判定（需人工核对此前状态）', baseline_verified: false, delta: '新文件出现；差异待核实', mechanism: '待核实', implication: '商业影响待核实（规则引擎不做推断）', next_check: `阅读 ${d.html_url}` },
      uncertainty: { known: `文件类型 ${d.type}；${d.citation || d.document_number}`, missing: '具体商业影响与适用产品', decision_at_risk: '待评估', next_doc: { agency: 'Federal Register', document: d.document_number } },
      misread: '自动发现条目只说明“出现了相关文件”，尚未判断商业影响。',
    },
  };
}

async function main() {
  fs.mkdirSync(CACHE, { recursive: true });
  const state = fs.existsSync(STATE_PATH) ? JSON.parse(fs.readFileSync(STATE_PATH, 'utf8')) : { last_complete_cutoff: null, sources: {}, fr_seen: {}, runs: [] };
  const from = state.last_complete_cutoff || '2026-12-01T16:30:00Z';
  state.open_gaps = state.open_gaps || [];
  const gapOf = (id) => state.open_gaps.find((g) => g.source === id);
  const runId = `watch-${NOW.replace(/[-:.]/g, '').slice(0, 15)}-${crypto.randomBytes(2).toString('hex')}`;
  const ci = process.env.GITHUB_RUN_ID ? { provider: 'GitHub Actions', run_id: process.env.GITHUB_RUN_ID, url: `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`, event: process.env.GITHUB_EVENT_NAME } : null;
  const run = { run_id: runId, mode: ONLY_GAPS ? 'gap_fill' : 'full', trigger: TRIGGER, ci, started_at: NOW, window: { from, to: NOW }, sources: [], open_gaps_before: JSON.parse(JSON.stringify(state.open_gaps)), counts: { new: 0, substantive: 0, repeat: 0, pending: 0 },
    model_usage: { model: '无（规则引擎）', reasoning_effort: '不适用', calls: 0, input_tokens: 0, output_tokens: 0 }, gaps: [] };
  const batch = { batch_id: `AUTO-${runId}`, collected_at: NOW, coverage: { from: core.etDate(from), to: core.etDate(NOW) }, sources: [], events: [] };
  const known = { ...WL.fr_known_docs, ...state.fr_seen };
  const fromDate = core.etDate(from);

  const todo = ONLY_GAPS ? WL.sources.filter((x) => gapOf(x.id)) : WL.sources;
  for (const src of todo) {
    const url = OVERRIDES[src.id] || src.url;
    const srcFrom = (gapOf(src.id) || {}).from || from;
    const srcFromDate = core.etDate(srcFrom);
    const rec = { id: src.id, label: src.label, status: 'unchanged', model_calls: 0, detail: '' };
    const st = state.sources[src.id] || {};
    try {
      if (src.kind === 'fr_documents' || src.kind === 'fr_public_inspection') {
        const api = OVERRIDES[src.id] || (src.kind === 'fr_documents'
          ? `https://www.federalregister.gov/api/v1/documents.json?per_page=100&order=newest&conditions[agencies][]=${src.agency}&conditions[publication_date][gte]=${srcFromDate}&fields[]=title&fields[]=publication_date&fields[]=document_number&fields[]=type&fields[]=effective_on&fields[]=comments_close_on&fields[]=abstract&fields[]=html_url&fields[]=citation&fields[]=agencies`
          : 'https://www.federalregister.gov/api/v1/public-inspection-documents/current.json');
        const data = JSON.parse(await get(api));
        let docs = data.results || [];
        if (src.kind === 'fr_public_inspection') docs = docs.filter((d) => (d.agencies || []).some((a) => /Medicare|Food and Drug|Health Resources/.test(a.name || a.raw_name || '')));
        let seen = 0, irrelevant = 0, added = 0;
        for (const d of docs) {
          if (known[d.document_number]) { seen++; continue; }
          state.fr_seen[d.document_number] = 'checked';
          if (!rel.test(`${d.title} ${d.abstract || ''}`) || excl.test(d.title)) { irrelevant++; continue; }
          const { source, event } = frEventFromDoc(d, src.kind === 'fr_public_inspection');
          state.fr_seen[d.document_number] = event.key; known[d.document_number] = event.key;
          batch.sources.push(source); batch.events.push(event); added++; run.counts.pending++;
        }
        run.counts.repeat += seen;
        rec.status = added ? 'new_items' : 'unchanged';
        rec.detail = `返回 ${docs.length} 份；已知/重复 ${seen}；规则判定无关 ${irrelevant}；新增待核实 ${added}`;
      } else {
        const buf = await get(url, true);
        const h = sha(buf);
        rec.sha256 = h.slice(0, 16); rec.bytes = buf.length;
        if (st.hash === h) { rec.status = 'unchanged'; rec.detail = `内容哈希相同（sha256 ${h.slice(0, 12)}…，${buf.length} 字节）：跳过文本抽取、差异比对与模型复读`; rec.skipped_steps = ['pdftotext/HTML 抽取', '行级差异', '规则判定', '模型复读（本来就不调用）']; }
        else if (!st.hash) {
          const txt = textOf(buf, url); if (txt) fs.writeFileSync(path.join(CACHE, `${src.id}.txt`), txt);
          if (src.kind === 'fda_novel_table') st.rows = parseFda(buf.toString('utf8')).map((r) => r.key);
          if (src.kind === 'uhc_bulletin_index') st.items = parseUhc(buf.toString('utf8'));
          rec.status = 'baseline'; rec.detail = '首次抓取：只记录基线，不算新进展';
        } else {
          const txt = textOf(buf, url);
          if (src.kind === 'fda_novel_table') {
            const rows = parseFda(buf.toString('utf8')); const prev = new Set(st.rows || []);
            const fresh = rows.filter((r) => !prev.has(r.key));
            for (const r of fresh) { const { source, event } = fdaEvent(r, url); batch.sources.push(source); batch.events.push(event); run.counts.pending++; }
            st.rows = rows.map((r) => r.key);
            rec.status = fresh.length ? 'new_items' : 'changed_no_new_rows'; rec.detail = `表格行 ${rows.length}；新增 ${fresh.length}（页面其他部分变化不计为新进展）`;
          } else if (src.kind === 'uhc_bulletin_index') {
            const items = parseUhc(buf.toString('utf8')); const prev = new Set(st.items || []);
            const fresh = items.filter((x) => !prev.has(x));
            st.items = items; rec.status = fresh.length ? 'new_items' : 'changed_no_new_rows';
            rec.detail = fresh.length ? `新公告：${fresh.join('；')}（列入待核实）` : '索引页变化但无新公告';
            run.counts.pending += fresh.length;
            for (const f of fresh) run.gaps.push({ source: src.id, note: `新公告需人工阅读：${f}` });
          } else {
            const oldT = fs.existsSync(path.join(CACHE, `${src.id}.txt`)) ? fs.readFileSync(path.join(CACHE, `${src.id}.txt`), 'utf8') : '';
            if (!txt) { rec.status = 'changed_unparsed'; rec.detail = '文件变化但无法抽取文本，列为待核实'; run.counts.pending++; }
            else {
              const df = lineDiff(oldT, txt);
              if (!df.added.length && !df.removed.length) { rec.status = 'unchanged_text'; rec.detail = '字节不同但文本相同（如重新上传）：不算新进展'; run.counts.repeat++; }
              else {
                rec.status = 'changed'; rec.detail = `文本行变化：+${df.added.length} / −${df.removed.length}，只送审变化行`;
                rec.diff = { added: df.added.slice(0, 20), removed: df.removed.slice(0, 20) };
                batch.events.push({ key: src.event_key, revision_note: `自动监测：${src.label} 文本变化（待核实）`,
                  changes: [{ key: `watch-${h.slice(0, 10)}`, date: core.etDate(NOW), type: 'pending', time_unverified: false, published_at: NOW,
                    summary: `监测到原文变化（+${df.added.length}/−${df.removed.length} 行），例：${(df.added[0] || df.removed[0] || '').slice(0, 120)}`, source_keys: [], changes_judgment: false }] });
                run.counts.pending++;
              }
              fs.writeFileSync(path.join(CACHE, `${src.id}.txt`), txt);
            }
          }
        }
        st.hash = h;
      }
      st.last_ok_at = NOW;
      const g = gapOf(src.id);
      if (g) { rec.gap_closed = { from: g.from, to: NOW, run_id: g.run_id }; state.open_gaps = state.open_gaps.filter((x) => x !== g); }
    } catch (e) {
      rec.status = 'failed'; rec.detail = `${e.name === 'AbortError' ? '超时' : e.message}`;
      run.gaps.push({ source: src.id, label: src.label, from: srcFrom, to: NOW, reason: rec.detail });
      const g = gapOf(src.id);
      if (g) { g.last_attempt = NOW; g.reason = rec.detail; }
      else state.open_gaps.push({ source: src.id, label: src.label, from: srcFrom, run_id: runId, run_cutoff: NOW, reason: rec.detail });
    }
    state.sources[src.id] = st;
    run.sources.push(rec);
  }

  const failed = run.sources.filter((s) => s.status === 'failed').length;
  run.status = !run.sources.length ? 'success' : failed === run.sources.length ? 'failed' : failed ? 'partial' : 'success';
  if (!ONLY_GAPS && run.status === 'success') { state.last_complete_cutoff = NOW; state.open_gaps = []; }
  if (ONLY_GAPS && !state.open_gaps.length) {
    // every gap closed: coverage is complete up to the cutoff of the run that left the gaps, not to now
    const cut = run.open_gaps_before.map((g) => g.run_cutoff).sort().slice(-1)[0];
    if (cut && (!state.last_complete_cutoff || cut > state.last_complete_cutoff)) state.last_complete_cutoff = cut;
  }
  run.open_gaps_after = state.open_gaps;
  run.last_complete_cutoff = state.last_complete_cutoff;
  // drop patch events whose target is unknown to the store
  const storePath = path.join(ROOT, 'store.json');
  const store = fs.existsSync(storePath) ? JSON.parse(fs.readFileSync(storePath, 'utf8')) : P.emptyStore();
  let ingest = null;
  if (batch.events.length) {
    batch.sources.forEach((s) => { if (!s.url) s.url = s.key; });
    const r = P.ingest(store, [batch], { now: NOW, runId });
    ingest = r.batches[0];
    fs.mkdirSync(path.join(ROOT, 'auto-batches'), { recursive: true });
    fs.writeFileSync(path.join(ROOT, 'auto-batches', `${batch.batch_id}.json`), JSON.stringify(batch, null, 2));
  } else {
    store.runs.push({ run_id: runId, started_at: NOW, finished_at: new Date().toISOString(), status: run.status === 'failed' ? 'failed' : run.status, batches: [], coverage: batch.coverage, totals: P.totals(store) });
  }
  if (ingest) store.runs[store.runs.length - 1].status = run.status === 'success' ? store.runs[store.runs.length - 1].status : run.status;
  run.ingest = ingest && { created: ingest.created, updated: ingest.updated, unchanged: ingest.unchanged, errors: ingest.errors };
  run.finished_at = new Date().toISOString();
  run.totals = P.totals(store);
  state.runs = [...(state.runs || []), { run_id: run.run_id, mode: run.mode, ci: run.ci, last_complete_cutoff: run.last_complete_cutoff, status: run.status, started_at: run.started_at, finished_at: run.finished_at, window: run.window, counts: run.counts, gaps: run.gaps.length }].slice(-60);
  fs.writeFileSync(storePath, JSON.stringify(store, null, 2));
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
  fs.mkdirSync(path.join(ROOT, 'watch-runs'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'watch-runs', `${runId}.json`), JSON.stringify(run, null, 2));
  console.log(JSON.stringify({ run_id: runId, mode: run.mode, last_complete_cutoff: run.last_complete_cutoff, open_gaps: state.open_gaps, status: run.status, window: run.window, counts: run.counts, model_usage: run.model_usage, sources: run.sources.map((s) => `${s.id}: ${s.status} — ${s.detail}`), gaps: run.gaps, ingest: run.ingest }, null, 2));
  process.exitCode = run.status === 'failed' ? 2 : 0;
}

function parseFda(html) {
  const rows = [];
  for (const tr of html.match(/<tr[\s\S]*?<\/tr>/gi) || []) {
    const cells = (tr.match(/<td[\s\S]*?<\/td>/gi) || []).map((c) => c.replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&amp;/g, ' ').replace(/\s+/g, ' ').trim());
    if (cells.length >= 5 && /\d{1,2}\/\d{1,2}\/\d{4}/.test(cells[3])) rows.push({ no: cells[0], name: cells[1], ingredient: cells[2], date: cells[3], use: cells[4], key: `${cells[1]}|${cells[3]}` });
  }
  return rows;
}
function fdaEvent(r, url) {
  const [m, d, y] = r.date.split('/').map(Number); const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const key = `fda-novel-${r.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${iso}`; const sk = `src-${key}`;
  return { source: { key: sk, url: `${url}#${encodeURIComponent(r.name)}`, publisher: 'FDA CDER', title: 'Novel Drug Approvals for 2026', doc_type: 'official', pub_date: iso, access: 'read', locator: `表格第 ${r.no} 行` },
    event: { key, title: `［自动发现］FDA 批准 ${r.name}（${r.ingredient}）`, summary: r.use, event_date: { date: iso, kind: 'event' }, policy_status: 'final', evidence: 'A', impact: 2, auto: true,
      topics: ['FDA 批准', '自动发现'], channels: [], audiences: ['Market Access/Payer 团队', '医学事务'], companies: [], products: [r.name], payers: [],
      key_dates: [{ kind: 'event', date: iso, label: 'FDA 批准', source_keys: [sk] }],
      changes: [{ key: 'approval', date: iso, type: 'pending', summary: `FDA 新药表新增：${r.name}，${r.use}。覆盖与可及性未核实。`, source_keys: [sk], changes_judgment: false }],
      claims: [{ key: 'c1', text: `${r.name}（${r.ingredient}）${r.date} 获批：${r.use}`, kind: 'fact', source_keys: [sk], locator: `表格第 ${r.no} 行` }],
      analysis: { fact: `${r.name} 获批`, prior: '未上市', baseline_verified: true, delta: '新批准', mechanism: '批准 ≠ 供货 ≠ 覆盖', implication: '待核实', next_check: '跟踪主要计划的新药审查政策' },
      misread: '批准日不是可及日。' } };
}
function parseUhc(html) {
  return [...new Set((html.match(/Medical Policy Update Bulletin:\s*[A-Z][a-z]+ \d{4}/g) || []))];
}

main().catch((e) => { console.error(e); process.exitCode = 3; });
