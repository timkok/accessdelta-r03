#!/usr/bin/env node
/* AccessDelta ingest: merges research batches into a canonical store.
 * - Stable IDs: EVT-/SRC-/CHG-/CLM- + first 8 hex of sha1(natural key). Re-importing never mints new IDs.
 * - Idempotent: a batch whose content hash was already ingested successfully is a no-op.
 * - Per-record validation: a bad record is skipped and logged; the run becomes "partial".
 * - Revision history: every content change to an event appends a revision with the fields changed.
 */
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');
const sid = (prefix, s) => `${prefix}-${sha1(s).slice(0, 8)}`;

const STATUS = ['final', 'proposed', 'pending_approval', 'announced', 'agreement', 'litigation', 'unverified', 'background'];
const EVID = ['A', 'B', 'C', 'D'];
const CHANGE = ['new', 'substantive', 'pending', 'repeat', 'evidence'];
const DATE_RE = /^\d{4}(-\d{2}(-\d{2})?)?$/;

function emptyStore() {
  return { schema_version: 1, events: {}, sources: {}, source_keys: {}, ingested_batches: {}, runs: [] };
}

function validDate(d) {
  if (!DATE_RE.test(d)) return false;
  const [y, m, dd] = d.split('-').map(Number);
  if (m && (m < 1 || m > 12)) return false;
  if (dd) { const t = new Date(Date.UTC(y, m - 1, dd)); if (t.getUTCMonth() !== m - 1) return false; }
  return true;
}

function resolveSources(keys, store, errs, where) {
  return (keys || []).map((k) => {
    const id = store.source_keys[k];
    if (!id) errs.push(`${where}: unknown source_key "${k}"`);
    return id;
  }).filter(Boolean);
}

function validateNew(raw) {
  const e = [];
  if (!raw.key) e.push('missing key');
  if (!raw.title) e.push('missing title');
  if (!raw.event_date || !validDate(raw.event_date.date || '')) e.push(`invalid event_date ${JSON.stringify(raw.event_date)}`);
  if (!STATUS.includes(raw.policy_status)) e.push(`invalid policy_status "${raw.policy_status}"`);
  if (!EVID.includes(raw.evidence)) e.push(`invalid evidence "${raw.evidence}"`);
  return e;
}
function validateParts(raw) {
  const e = [];
  if (raw.evidence !== undefined && !EVID.includes(raw.evidence)) e.push(`invalid evidence "${raw.evidence}"`);
  if (raw.policy_status !== undefined && !STATUS.includes(raw.policy_status)) e.push(`invalid policy_status "${raw.policy_status}"`);
  for (const c of raw.changes || []) {
    if (!c.key) e.push('change missing key');
    if (!CHANGE.includes(c.type)) e.push(`change ${c.key}: invalid type "${c.type}"`);
    if (!validDate(c.date || '')) e.push(`change ${c.key}: invalid date "${c.date}"`);
  }
  for (const d of raw.key_dates || []) if (!validDate(d.date || '')) e.push(`key_date ${d.kind}: invalid date "${d.date}"`);
  for (const c of raw.claims || []) if (!c.key || !['fact', 'inference', 'open'].includes(c.kind)) e.push(`claim ${c.key}: invalid`);
  return e;
}

const kdId = (d) => `${d.kind}|${d.date}`;

function mergeEvent(prev, raw, store, ctx) {
  const errs = [];
  const ev = prev ? JSON.parse(JSON.stringify(prev)) : { id: sid('EVT', `event:${raw.key}`), key: raw.key, changes: [], claims: [], key_dates: [], revisions: [] };
  const scalar = ['title', 'summary', 'policy_status', 'evidence', 'impact', 'misread', 'event_date', 'uncertainty', 'analysis', 'prep', 'actions', 'corrections', 'why_today'];
  for (const f of scalar) if (raw[f] !== undefined) ev[f] = raw[f];
  for (const f of ['topics', 'channels', 'audiences', 'companies', 'products', 'payers']) if (raw[f] !== undefined) ev[f] = raw[f];
  if (raw.analysis_patch) ev.analysis = { ...(ev.analysis || {}), ...raw.analysis_patch };
  for (const rm of raw.remove_key_dates || []) ev.key_dates = ev.key_dates.filter((d) => kdId(d) !== kdId(rm));
  for (const d of raw.key_dates || []) {
    const nd = { kind: d.kind, date: d.date, label: d.label, status: d.status, estimated: !!d.estimated, source_ids: resolveSources(d.source_keys, store, errs, `key_date ${d.kind}`) };
    const i = ev.key_dates.findIndex((x) => kdId(x) === kdId(nd));
    if (i >= 0) ev.key_dates[i] = nd; else ev.key_dates.push(nd);
  }
  for (const c of raw.changes || []) {
    const id = sid('CHG', `${raw.key}|${c.key}`);
    const nc = { id, date: c.date, type: c.type, summary: c.summary, from: c.from, to: c.to, changes_judgment: !!c.changes_judgment,
      published_at: c.published_at, time_unverified: !!c.time_unverified, earliest_public_at: c.earliest_public_at, proof: c.proof, prior_proof: c.prior_proof, source_ids: resolveSources(c.source_keys, store, errs, `change ${c.key}`) };
    const i = ev.changes.findIndex((x) => x.id === id);
    if (i >= 0) { nc.recorded_at = ev.changes[i].recorded_at; ev.changes[i] = nc; }
    else { nc.recorded_at = ctx.now; ev.changes.push(nc); }
  }
  for (const c of raw.claims || []) {
    const id = sid('CLM', `${raw.key}|${c.key}`);
    const nc = { id, text: c.text, kind: c.kind, locator: c.locator, source_ids: resolveSources(c.source_keys, store, errs, `claim ${c.key}`) };
    const i = ev.claims.findIndex((x) => x.id === id);
    if (i >= 0) ev.claims[i] = nc; else ev.claims.push(nc);
  }
  ev.changes.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  ev.key_dates.sort((a, b) => (a.date < b.date ? -1 : 1));
  return { ev, errs };
}

function contentOf(ev) { const { revisions, ...rest } = ev; const c = JSON.parse(JSON.stringify(rest)); for (const ch of c.changes || []) delete ch.recorded_at; return c; }
function changedFields(a, b) {
  if (!a) return ['(created)'];
  const ka = contentOf(a), kb = contentOf(b);
  return [...new Set([...Object.keys(ka), ...Object.keys(kb)])].filter((k) => JSON.stringify(ka[k]) !== JSON.stringify(kb[k]));
}

function ingestBatch(store, batch, ctx) {
  const hash = sha1(JSON.stringify(batch));
  const res = { batch_id: batch.batch_id, hash: hash.slice(0, 12), status: 'success', created: 0, updated: 0, unchanged: 0, sources_new: 0, errors: [] };
  const prior = store.ingested_batches[batch.batch_id];
  if (prior && prior.hash === res.hash && prior.status === 'success') { res.status = 'noop'; return res; }

  for (const s of batch.sources || []) {
    if (!s.key || !s.url) { res.errors.push(`source missing key/url: ${JSON.stringify(s).slice(0, 80)}`); continue; }
    const id = sid('SRC', s.url);
    if (!store.sources[id]) res.sources_new++;
    const { key, ...rest } = s;
    store.sources[id] = { id, ...rest, first_seen: (store.sources[id] || {}).first_seen || ctx.now };
    store.source_keys[s.key] = id;
  }
  for (const raw of batch.events || []) {
    const prev = raw.key ? store.events[sid('EVT', `event:${raw.key}`)] : null;
    const verrs = [...(prev ? [] : validateNew(raw)), ...validateParts(raw)];
    if (verrs.length) { res.errors.push(`event ${raw.key || '?'}: ${verrs.join('; ')}`); continue; }
    const { ev, errs } = mergeEvent(prev, raw, store, ctx);
    if (errs.length) { res.errors.push(`event ${raw.key}: ${errs.join('; ')}`); continue; }
    const fields = changedFields(prev, ev);
    if (!fields.length) { res.unchanged++; continue; }
    ev.revisions = [...(prev ? prev.revisions : []), { rev: (prev ? prev.revisions.length : 0) + 1, at: ctx.now, run_id: ctx.runId, batch_id: batch.batch_id, fields, note: raw.revision_note || (prev ? '字段更新' : '首次录入'), ...(raw.revision_kind ? { kind: raw.revision_kind } : {}) }];
    store.events[ev.id] = ev;
    prev ? res.updated++ : res.created++;
  }
  if (res.errors.length) res.status = 'partial';
  store.ingested_batches[batch.batch_id] = { hash: res.hash, status: res.status, at: ctx.now };
  return res;
}

function ingest(store, batches, ctx) {
  const run = { run_id: ctx.runId, started_at: ctx.now, batches: [], status: 'success' };
  for (const b of batches) {
    if (b.__error) { run.batches.push({ batch_id: b.__file, status: 'failed', errors: [b.__error] }); continue; }
    run.batches.push(ingestBatch(store, b, ctx));
  }
  const st = run.batches.map((b) => b.status);
  run.status = st.includes('failed') ? (st.every((s) => s === 'failed') ? 'failed' : 'partial') : st.includes('partial') ? 'partial' : 'success';
  run.finished_at = ctx.finishedAt || ctx.now;
  const cov = batches.filter((b) => !b.__error && b.coverage).map((b) => b.coverage);
  run.coverage = cov.length ? { from: cov.map((c) => c.from).sort()[0], to: cov.map((c) => c.to).sort().slice(-1)[0] } : null;
  run.totals = totals(store);
  store.runs.push(run);
  return run;
}

function totals(store) {
  const evs = Object.values(store.events);
  return { events: evs.length, sources: Object.keys(store.sources).length, claims: evs.reduce((n, e) => n + e.claims.length, 0), changes: evs.reduce((n, e) => n + e.changes.length, 0), revisions: evs.reduce((n, e) => n + e.revisions.length, 0) };
}
function lastFullSuccess(store) { return [...store.runs].reverse().find((r) => r.status === 'success') || null; }

function loadBatchFiles(files) {
  return files.map((f) => { try { const b = JSON.parse(fs.readFileSync(f, 'utf8')); b.__file = path.basename(f); return b; } catch (err) { return { __file: path.basename(f), __error: `unreadable: ${err.message}` }; } })
    .map((b) => { if (b.__error) return b; const { __file, ...rest } = b; Object.defineProperty(rest, '__file', { value: __file, enumerable: false }); return rest; });
}

module.exports = { emptyStore, ingest, ingestBatch, loadBatchFiles, lastFullSuccess, totals, sid };

if (require.main === module) {
  const args = process.argv.slice(2);
  const storeIdx = args.indexOf('--store');
  const storePath = storeIdx >= 0 ? args.splice(storeIdx, 2)[1] : path.join(__dirname, '..', '..', 'data', 'store.json');
  const files = args.length ? args : fs.readdirSync(path.join(__dirname, '..', 'research')).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(__dirname, '..', 'research', f));
  const store = fs.existsSync(storePath) ? JSON.parse(fs.readFileSync(storePath, 'utf8')) : emptyStore();
  const now = new Date().toISOString();
  const runId = `run-${now.replace(/[-:.]/g, '').slice(0, 15)}-${crypto.randomBytes(2).toString('hex')}`;
  const run = ingest(store, loadBatchFiles(files), { now, runId, finishedAt: new Date().toISOString() });
  fs.mkdirSync(path.dirname(storePath), { recursive: true });
  fs.writeFileSync(storePath, JSON.stringify(store, null, 2));
  console.log(JSON.stringify({ run_id: run.run_id, status: run.status, batches: run.batches.map((b) => ({ id: b.batch_id, status: b.status, created: b.created, updated: b.updated, unchanged: b.unchanged, errors: b.errors })), totals: run.totals }, null, 2));
  process.exitCode = run.status === 'failed' ? 2 : 0;
}
