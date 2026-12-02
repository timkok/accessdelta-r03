#!/usr/bin/env node
/* Build: store.json -> data exports (JSON/CSV), frozen cutoff snapshot, and the single-file site. */
'use strict';
const fs = require('fs');
const path = require('path');
const core = require('../lib/core.js');
const { lastFullSuccess } = require('./ingest.js');

const ROOT = path.join(__dirname, '..');
const DATA = path.join(ROOT, '..', 'data');
const SNAPSHOT = { id: 'r02', date: '2026-12-01', cutoffISO: '2026-12-01T16:30:00Z', label: '2026-12-01 11:30（R02 验收快照）' };
const R01_SNAPSHOT = { id: 'r01', date: '2026-12-01', cutoffISO: '2026-12-01T12:00:00Z', label: '2026-12-01 07:00（R01 固定快照）' };

function csv(rows, cols) {
  const esc = (v) => { const s = v == null ? '' : Array.isArray(v) ? v.join('; ') : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.join(','), ...rows.map((r) => cols.map((c) => esc(r[c])).join(','))].join('\n') + '\n';
}
function slimView(v) { return JSON.parse(JSON.stringify(v, (k, val) => (k === 'event' && val && val.id ? { id: val.id, title: val.title } : val))); }

function build(storePath = path.join(DATA, 'store.json'), outDir = DATA, siteOut = path.join(ROOT, '..', 'docs', 'index.html')) {
  const store = JSON.parse(fs.readFileSync(storePath, 'utf8'));
  const events = Object.values(store.events).sort((a, b) => a.id.localeCompare(b.id));
  const sources = store.sources;
  const lastRun = store.runs[store.runs.length - 1] || null;
  const lfs = lastFullSuccess(store);
  const coverage = { from: '2026-11-25', to: '2026-12-01', to_note: '12-01 为当日部分覆盖（R02 截至 11:30 美东）', cutoff: SNAPSHOT };
  const wsPath = path.join(outDir, 'watch-state.json');
  const ws = fs.existsSync(wsPath) ? JSON.parse(fs.readFileSync(wsPath, 'utf8')) : null;
  const wrDir = path.join(outDir, 'watch-runs');
  const lastWatch = fs.existsSync(wrDir) ? fs.readdirSync(wrDir).filter((f) => f.endsWith('.json')).sort().map((f) => JSON.parse(fs.readFileSync(path.join(wrDir, f), 'utf8'))).slice(-1)[0] || null : null;
  const r01Path = path.join(outDir, 'r01-snapshot', 'store.json');
  const r01 = fs.existsSync(r01Path) ? JSON.parse(fs.readFileSync(r01Path, 'utf8')) : null;

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'events.json'), JSON.stringify(events, null, 2));
  fs.writeFileSync(path.join(outDir, 'sources.json'), JSON.stringify(Object.values(sources), null, 2));
  fs.writeFileSync(path.join(outDir, 'runs.json'), JSON.stringify(store.runs, null, 2));
  fs.writeFileSync(path.join(outDir, 'events.csv'), csv(events.map((e) => ({ ...e, event_date: e.event_date.date, event_date_precision: core.precisionOf(e.event_date.date), main_event_id: e.id })),
    ['id', 'main_event_id', 'title', 'policy_status', 'evidence', 'impact', 'event_date', 'event_date_precision', 'topics', 'channels', 'audiences', 'companies', 'products', 'payers', 'misread']));
  fs.writeFileSync(path.join(outDir, 'changes.csv'), csv(events.flatMap((e) => e.changes.map((c) => ({ ...c, event_id: e.id, main_event_id: e.id, precision: core.precisionOf(c.date) }))),
    ['id', 'event_id', 'main_event_id', 'date', 'precision', 'type', 'summary', 'from', 'to', 'changes_judgment', 'time_unverified', 'published_at', 'recorded_at', 'source_ids']));
  fs.writeFileSync(path.join(outDir, 'claims.csv'), csv(events.flatMap((e) => e.claims.map((c) => ({ ...c, event_id: e.id }))), ['id', 'event_id', 'kind', 'text', 'locator', 'source_ids']));
  fs.writeFileSync(path.join(outDir, 'key_dates.csv'), csv(events.flatMap((e) => e.key_dates.map((d) => ({ ...d, event_id: e.id, precision: core.precisionOf(d.date) }))), ['event_id', 'kind', 'date', 'precision', 'status', 'estimated', 'label', 'source_ids']));
  fs.writeFileSync(path.join(outDir, 'sources.csv'), csv(Object.values(sources), ['id', 'publisher', 'title', 'doc_type', 'pub_date', 'access', 'locator', 'url', 'note']));
  fs.writeFileSync(path.join(outDir, 'claim_source_map.csv'), csv(events.flatMap((e) => e.claims.flatMap((c) => c.source_ids.map((sid) => ({ event_id: e.id, event_key: e.key, claim_id: c.id, kind: c.kind, claim: c.text, claim_locator: c.locator, source_id: sid, publisher: (sources[sid] || {}).publisher, source_title: (sources[sid] || {}).title, source_pub_date: (sources[sid] || {}).pub_date, source_url: (sources[sid] || {}).url })))),
    ['event_id', 'event_key', 'claim_id', 'kind', 'claim', 'claim_locator', 'source_id', 'publisher', 'source_title', 'source_pub_date', 'source_url']));
  fs.writeFileSync(path.join(outDir, 'revisions.json'), JSON.stringify(events.map((e) => ({ event_id: e.id, revisions: e.revisions })), null, 2));

  const snap = {
    as_of: SNAPSHOT, generated_at: new Date().toISOString(), coverage,
    today: slimView(core.todayView(events, SNAPSHOT)),
    week: slimView(core.weekView(events, SNAPSHOT)),
    upcoming_90d: slimView(core.upcomingView(events, SNAPSHOT, 90)),
    priority: slimView(core.priorityView(events, SNAPSHOT, 6)),
    uncertainty: slimView(core.uncertaintyView(events, SNAPSHOT, 6)),
  };
  // R02 acceptance snapshot is frozen (data/r02-snapshot/, byte-identical to the R02 delivery); never rewritten here.
  const snapPath = path.join(outDir, 'snapshot-2026-12-01T1130ET-R02.json');
  if (!fs.existsSync(snapPath)) fs.writeFileSync(snapPath, JSON.stringify(snap, null, 2));
  // editions: each watch run is a published edition; since-last compares the latest with the previous full run
  const wruns = ws && ws.runs ? ws.runs : [];
  const cur = wruns[wruns.length - 1] || null;
  const curFull = [...wruns].reverse().find((r) => r.mode !== 'gap_fill') || cur;
  const prev = curFull ? [...wruns].reverse().find((r) => r.started_at < curFull.started_at && r.mode !== 'gap_fill') || null : null;
  const curCut = cur ? (cur.mode === 'gap_fill' ? (ws.last_complete_cutoff || cur.started_at) : cur.started_at) : null;
  const liveAsOf = cur ? { date: core.etDate(curCut), label: `${core.etDate(curCut)} ${core.etTime(curCut)}`, cutoffISO: curCut } : SNAPSHOT;
  const since = core.sinceLastView(events, prev && prev.started_at, cur && cur.finished_at);
  const view = { as_of: liveAsOf, generated_at: new Date().toISOString(), edition: cur, previous_edition: prev,
    since_last: { counts: since.counts, total: since.total, items: since.items.map((x) => ({ kind: x.kind, date: x.date, event_id: x.event.id, title: x.event.title, change_id: x.change && x.change.id, revision: x.revision && x.revision.rev })) },
    lead: (() => { const l = core.leadPick(events, liveAsOf); return l.pick ? { event_id: l.pick.event.id, change_id: l.pick.change.id, considered: l.considered, window: [l.from, l.to] } : { considered: 0 }; })(),
    prep: slimView(core.prepView(events, liveAsOf, 90)), uncertainty: slimView(core.uncertaintyView(events, liveAsOf, 4)) };
  fs.writeFileSync(path.join(outDir, 'view-latest.json'), JSON.stringify(view, null, 2));
  const usagePath = path.join(outDir, 'usage.json');
  const usage = fs.existsSync(usagePath) ? JSON.parse(fs.readFileSync(usagePath, 'utf8')) : null;
  const r02Path = path.join(outDir, 'r02-snapshot', 'store.json');
  const r02 = fs.existsSync(r02Path) ? JSON.parse(fs.readFileSync(r02Path, 'utf8')) : null;

  const bundle = { generated_at: new Date().toISOString(), snapshot: SNAPSHOT, r01_snapshot: R01_SNAPSHOT, coverage, events, sources, runs: store.runs.slice(-20), last_run: lastRun, last_full_success: lfs,
    usage, editions: wruns.slice(-30), previous_edition: prev, open_gaps: ws ? ws.open_gaps || [] : [],
    r02: r02 ? { events: Object.values(r02.events), sources: r02.sources } : null,
    watch: ws ? { last_complete_cutoff: ws.last_complete_cutoff, last_run: lastWatch && { run_id: lastWatch.run_id, mode: lastWatch.mode, ci: lastWatch.ci, trigger: lastWatch.trigger, status: lastWatch.status, started_at: lastWatch.started_at, finished_at: lastWatch.finished_at, window: lastWatch.window, counts: lastWatch.counts, gaps: lastWatch.gaps, model_usage: lastWatch.model_usage, sources: lastWatch.sources.map(({ diff, ...x }) => x) } } : null,
    r01: r01 ? { events: Object.values(r01.events), sources: r01.sources, last_full_success: lastFullSuccess(r01) } : null };
  const tpl = fs.readFileSync(path.join(ROOT, 'site', 'template.html'), 'utf8');
  const html = tpl
    .replace('/*__CORE__*/', () => fs.readFileSync(path.join(ROOT, 'lib', 'core.js'), 'utf8'))
    .replace('/*__APP__*/', () => fs.readFileSync(path.join(ROOT, 'site', 'app.js'), 'utf8'))
    .replace('"__DATA__"', () => JSON.stringify(bundle).replace(/</g, '\\u003c'));
  fs.mkdirSync(path.dirname(siteOut), { recursive: true });
  fs.writeFileSync(siteOut, html);
  return { events: events.length, bytes: html.length, snap };
}

module.exports = { build, SNAPSHOT };
if (require.main === module) {
  const r = build();
  console.log(`built ${r.events} events, site ${Math.round(r.bytes / 1024)} KB`);
  console.log('today:', JSON.stringify({ confirmed: r.snap.today.confirmed.length, pending: r.snap.today.pending.map((x) => x.event.title), backfilled: r.snap.today.backfilledToday.length }));
  console.log('week counts:', JSON.stringify(r.snap.week.counts), 'events', r.snap.week.eventCount, 'repeat reports', r.snap.week.reportCount);
  console.log('week groups:', r.snap.week.groups.map((g) => `${g.cls}:${g.event.title.slice(0, 30)}`).join(' | '));
  console.log('imprecise:', r.snap.week.imprecise.map((g) => g.change.date + ' ' + g.event.title.slice(0, 20)).join(' | '));
  console.log('scheduled:', r.snap.week.scheduled.map((s) => s.date.date + ' ' + s.event.title.slice(0, 20)).join(' | '));
  console.log('upcoming:', r.snap.upcoming_90d.rows.map((x) => `${x.date.date}${x.today ? '[TODAY]' : ''} ${x.date.kind}`).join(' | '));
  console.log('priority:', r.snap.priority.map((p) => `${p.score} ${p.event.title.slice(0, 25)}`).join(' | '));
  console.log('uncertainty:', r.snap.uncertainty.map((p) => `${p.score} ${p.event.title.slice(0, 25)}`).join(' | '));
}
