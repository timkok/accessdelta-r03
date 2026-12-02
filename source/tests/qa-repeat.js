// R03 repeat-delivery check: re-send batch-004 unchanged, then the same content under a new batch_id.
// Compares event count, revision count and the published page payload (minus build timestamps) before/after,
// and verifies the frozen R01 and R02 snapshots still restore.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const C = require('../lib/core.js'), P = require('./../pipeline/ingest.js');
const D = path.join(__dirname, '..', '..', 'data');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex').slice(0, 16);
const store = JSON.parse(fs.readFileSync(path.join(D, 'store.json'), 'utf8'));
const pageBefore = fs.readFileSync(path.join(D, '..', 'docs', 'index.html'), 'utf8');
const strip = (h) => h.replace(/"generated_at":"[^"]+"/g, '').replace(/"finished_at":"[^"]+"/g, '');
const before = { ...P.totals(store), events_payload_sha: sha(JSON.stringify(Object.values(store.events))) };
const b4 = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'research', 'batch-004.json'), 'utf8'));
const now = new Date().toISOString();
const r1 = P.ingest(store, [b4], { now, runId: 'qa-repeat-same' }).batches[0];
const b4b = { ...JSON.parse(JSON.stringify(b4)), batch_id: b4.batch_id + '-REDELIVERED' };
const r2 = P.ingest(store, [b4b], { now, runId: 'qa-repeat-newid' }).batches[0];
const after = { ...P.totals(store), events_payload_sha: sha(JSON.stringify(Object.values(store.events))) };
// R01 / R02 restore
const r01 = JSON.parse(fs.readFileSync(path.join(D, 'r01-snapshot', 'store.json'), 'utf8'));
const r01snap = JSON.parse(fs.readFileSync(path.join(D, 'r01-snapshot', 'snapshot-2026-12-01T0700ET.json'), 'utf8'));
const r01w = C.weekView(Object.values(r01.events), { date: '2026-12-01', cutoffISO: '2026-12-01T12:00:00Z' });
const r02 = JSON.parse(fs.readFileSync(path.join(D, 'r02-snapshot', 'store.json'), 'utf8'));
const r02snap = JSON.parse(fs.readFileSync(path.join(D, 'r02-snapshot', 'snapshot-2026-12-01T1130ET-R02.json'), 'utf8'));
const r02w = C.weekView(Object.values(r02.events), { date: '2026-12-01', cutoffISO: '2026-12-01T16:30:00Z' });
const out = {
  ran_at: now, note: 'In-memory re-ingest on a copy of data/store.json; the production store file is not rewritten by this check.',
  same_batch: { status: r1.status, created: r1.created, updated: r1.updated, unchanged: r1.unchanged },
  same_content_new_batch_id: { status: r2.status, created: r2.created, updated: r2.updated, unchanged: r2.unchanged },
  before, after, identical: JSON.stringify({ e: before.events, r: before.revisions, c: before.claims, ch: before.changes, s: before.events_payload_sha }) === JSON.stringify({ e: after.events, r: after.revisions, c: after.claims, ch: after.changes, s: after.events_payload_sha }),
  published_page_sha_without_timestamps: sha(strip(pageBefore)),
  r01_restore: { store_sha: sha(fs.readFileSync(path.join(D, 'r01-snapshot', 'store.json'))), snapshot_sha: sha(fs.readFileSync(path.join(D, 'r01-snapshot', 'snapshot-2026-12-01T0700ET.json'))),
    recomputed_counts: r01w.counts, snapshot_counts: r01snap.week.counts, match: JSON.stringify(r01w.counts) === JSON.stringify(r01snap.week.counts) },
  r02_restore: { store_sha: sha(fs.readFileSync(path.join(D, 'r02-snapshot', 'store.json'))), snapshot_sha: sha(fs.readFileSync(path.join(D, 'r02-snapshot', 'snapshot-2026-12-01T1130ET-R02.json'))),
    recomputed_counts: r02w.counts, snapshot_counts: r02snap.week.counts, match: JSON.stringify(r02w.counts) === JSON.stringify(r02snap.week.counts),
    oxbryta_impact_in_r02: Object.values(r02.events).find((e) => e.key === 'oxbryta-nda-withdrawal').impact },
};
console.log(JSON.stringify(out, null, 2));
