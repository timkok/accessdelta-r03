#!/usr/bin/env node
/* Acceptance tests ①–⑥ (logic + pipeline). Test data lives in tests/fixtures and never touches data/store.json.
 * ④ (UI paths) and ⑦ (access control) are run in a real browser / against the deployed URL; see qa/TEST_REPORT.md.
 * Output: qa/test-results.json */
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const C = require('../lib/core.js');
const P = require('../pipeline/ingest.js');

const FIX = path.join(__dirname, 'fixtures');
const QA = path.join(__dirname, '..', '..', 'qa');
const results = [];
function check(id, name, input, expected, actualFn) {
  let actual, pass;
  try { actual = actualFn(); pass = JSON.stringify(actual) === JSON.stringify(expected); }
  catch (e) { actual = `THREW: ${e.message}`; pass = false; }
  results.push({ id, name, input, expected, actual, status: pass ? 'PASS' : 'FAIL' });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${name}${pass ? '' : `\n      expected ${JSON.stringify(expected)}\n      actual   ${JSON.stringify(actual)}`}`);
}

// ---------- fixture events (synthetic, clearly marked; isolated from research data) ----------
const fx = JSON.parse(fs.readFileSync(path.join(FIX, 'events.fixture.json'), 'utf8'));
const EV = fx.events;
const byKey = (k) => EV.find((e) => e.key === k);
const ASOF = { date: '2026-12-01', cutoffISO: '2026-12-01T12:00:00Z' };

// ① backfill vs. substantive change today
const t1 = C.todayView(EV, ASOF);
check('1a', '历史补录（事件日 11-20，今天录入）不进今日', 'FX-BACKFILL: change.date=2026-11-20, recorded_at=2026-12-01T15:00Z', false,
  () => t1.confirmed.some((x) => x.event.key === 'FX-BACKFILL'));
check('1b', '历史补录被识别为“今日补录”并单独计数', '同上', true, () => t1.backfilledToday.some((x) => x.event.key === 'FX-BACKFILL'));
check('1c', '已有事件今天发生经证实的实质变化 → 进今日', 'FX-OLD-UPDATED: event_date=2026-10-01, change{date:2026-12-01,type:substantive}', true,
  () => t1.confirmed.some((x) => x.event.key === 'FX-OLD-UPDATED' && x.change.type === 'substantive'));
check('1d', '进今日后保留原始事件日', '同上', '2026-10-01', () => t1.confirmed.find((x) => x.event.key === 'FX-OLD-UPDATED').event.event_date.date);
check('1e', '发布时刻未证实的当日条目进“待核实”，不进已证实', 'FX-TIME-UNKNOWN: change 2026-12-01, time_unverified', [false, true],
  () => [t1.confirmed.some((x) => x.event.key === 'FX-TIME-UNKNOWN'), t1.pending.some((x) => x.event.key === 'FX-TIME-UNKNOWN')]);
check('1f', '晚于研究截止发布的变化不计入', 'FX-POSTCUTOFF: published_at 2026-12-01T17:05Z > cutoff 12:00Z', false,
  () => t1.confirmed.concat(t1.pending).some((x) => x.event.key === 'FX-POSTCUTOFF'));

// ② ET date + 7-day boundary + dedupe
check('2a', 'UTC→美东日期：2026-12-02T04:30Z = 美东 12-01 23:30', '2026-12-02T04:30:00Z', '2026-12-01', () => C.etDate('2026-12-02T04:30:00Z'));
check('2b', 'UTC→美东日期：2026-12-02T05:00Z = 美东 12-02 00:00', '2026-12-02T05:00:00Z', '2026-12-02', () => C.etDate('2026-12-02T05:00:00Z'));
check('2c', '夏令时结束日边界：2026-11-01T03:30Z = 美东 10-31（EDT）', '2026-11-01T03:30:00Z', '2026-10-31', () => C.etDate('2026-11-01T03:30:00Z'));
const w = C.weekView(EV, ASOF);
check('2d', '7 天窗口 = 11-25 至 12-01（含两端）', 'asOf 2026-12-01', ['2026-11-25', '2026-12-01'], () => [w.from, w.to]);
check('2e', '11-24 变化不在窗口；11-25 在窗口', 'FX-EDGE-OUT(11-24), FX-EDGE-IN(11-25)', [false, true],
  () => [w.groups.some((g) => g.event.key === 'FX-EDGE-OUT'), w.groups.some((g) => g.event.key === 'FX-EDGE-IN')]);
check('2f', '未来日期（12-02）变化不计入', 'FX-FUTURE change 2026-12-02', false, () => w.groups.some((g) => g.event.key === 'FX-FUTURE'));
check('2g', '三篇重复报道归到一个主事件', 'FX-MAIN: new(11-26) + 3×repeat(11-26,11-27,11-28)', { groups: 1, cls: 'new', repeats: 3 },
  () => { const g = w.groups.filter((x) => x.event.key === 'FX-MAIN'); return { groups: g.length, cls: g[0].cls, repeats: g[0].repeats }; });
check('2h', '主事件计数只算一次（新进展 = 1 + FX-EDGE-IN 1 = 2）', '所有夹具', 2, () => w.counts.new);
check('2i', '仅月份精度的变化不计入 7 天计数，单列“日期精度不足”', 'FX-MONTH change date 2026-11', [false, true],
  () => [w.groups.some((g) => g.event.key === 'FX-MONTH'), w.imprecise.some((x) => x.event.key === 'FX-MONTH')]);

// ③ upcoming display
const u = C.upcomingView(EV, ASOF, 90);
const row = (k, kind) => u.rows.find((r) => r.event.key === k && r.date.kind === kind);
check('3a', '已定案 vs 提案区分', 'FX-FINAL effective 12-20 final；FX-PROPOSED comment_close 12-15 proposed', [true, false],
  () => [row('FX-FINAL', 'effective').isFinal, row('FX-PROPOSED', 'comment_close').isFinal]);
check('3b', '当日生效被单独标识', 'FX-TODAY-EFF effective 2026-12-01', [true, true],
  () => [row('FX-TODAY-EFF', 'effective').today, u.todayEffective.some((r) => r.event.key === 'FX-TODAY-EFF')]);
check('3c', '月份精度日期保留月份并标注', 'FX-MONTHDATE effective 2027-01', ['month', '2027-01', '2027-01（仅精确到月）'],
  () => { const r = row('FX-MONTHDATE', 'effective'); return [r.precision, r.date.date, C.fmtDate(r.date.date)]; });
check('3d', '不同价格适用年度分别展示：2027 在 90 天内，2028 在 90 天外', 'FX-PAYYEARS payment_start 2027-01-01 & 2028-01-01', [true, false],
  () => [u.rows.some((r) => r.event.key === 'FX-PAYYEARS' && r.date.date === '2027-01-01'), u.rows.some((r) => r.event.key === 'FX-PAYYEARS' && r.date.date === '2028-01-01')]);
check('3e', '预计日期保留“预计”标记', 'FX-PROPOSED comment_close estimated=true', true, () => row('FX-PROPOSED', 'comment_close').date.estimated);
check('3f', '按日期升序排列', '全部行', true, () => u.rows.every((r, i) => i === 0 || u.rows[i - 1].sortKey <= r.sortKey));
check('3g', '公告日不进入“接下来”列表（只列前瞻日期）', 'FX-FINAL announced 2026-11-10', false, () => u.rows.some((r) => r.date.kind === 'announced'));

// ④ filter logic on real research data (UI paths are verified in the browser; see TEST_REPORT)
const STORE_PATH = path.join(__dirname, '..', '..', 'data', 'store.json');
const store = fs.existsSync(STORE_PATH) ? JSON.parse(fs.readFileSync(STORE_PATH, 'utf8')) : (() => {
  // Standalone source.zip: rebuild the store in memory from research batches (no file is written).
  const RD = path.join(__dirname, '..', 'research');
  const s = P.emptyStore();
  P.ingest(s, P.loadBatchFiles(fs.readdirSync(RD).filter((f) => f.endsWith('.json')).sort().map((f) => path.join(RD, f))), { now: new Date().toISOString(), runId: 'test-inmem' });
  return s;
})();
const REAL = Object.values(store.events);
const F = (o) => Object.assign({}, C.EMPTY_FILTER, o);
const RA = { date: '2026-12-01', cutoffISO: '2026-12-01T12:00:00Z' };
check('4a', '组合筛选：主题=340B 且 证据=A', "{topic:'340B', evidence:'A'}", ['CY2027 OPPS 最终规则：340B 采购药品支付降至 ASP−28%，非药品服务预算中性上调'],
  () => C.applyFilters(REAL, F({ topic: '340B', evidence: 'A' }), RA).map((e) => e.title));
check('4b', '组合筛选计数：关键词 Zepbound + Payer=Express Scripts', "{q:'Zepbound', payer:'Express Scripts'}", 1,
  () => C.applyFilters(REAL, F({ q: 'Zepbound', payer: 'Express Scripts' }), RA).length);
check('4c', '零结果组合', "{topic:'FDA 批准', status:'proposed'}", 0, () => C.applyFilters(REAL, F({ topic: 'FDA 批准', status: 'proposed' }), RA).length);
check('4d', '清除后恢复全部', 'EMPTY_FILTER', REAL.length, () => C.applyFilters(REAL, F({}), RA).length);
check('4e', '重复报道来源名可搜到主事件', "{q:'DistilINFO'}", ['ipay2028-negotiated-prices'], () => C.applyFilters(REAL, F({ q: 'DistilINFO' }), RA).map((e) => e.key));
check('4f', '进展分类筛选：近 7 天“仅重复报道”', "{cls:'repeat'}", 2, () => C.applyFilters(REAL, F({ cls: 'repeat' }), RA).length);
check('4g', '日期区间筛选（含月份/年份精度重叠：Amgen 2026-12、CVS 仅知 2026 年）', "{dateFrom:'2026-12-10', dateTo:'2026-12-10'}", ['ipay2029-cycle-deadlines', 'amgen-opdivo-biosimilar-settlement', 'cvs-aetna-cgm-libre'].sort(),
  () => C.applyFilters(REAL, F({ dateFrom: '2026-12-10', dateTo: '2026-12-10' }), RA).map((e) => e.key).sort());

// ⑤ real event end-to-end: discover → explain → locate source → extract brief
const ipay = REAL.find((e) => e.key === 'ipay2028-negotiated-prices');
const rw = C.weekView(REAL, RA);
check('5a', '发现变化：IPAY 2028 在 7 天视图中以“仅重复报道”出现（事件日 11-23 在窗口外）', 'weekView(real, 2026-12-01)', { cls: 'repeat', repeats: 2, event_date: '2026-11-23' },
  () => { const g = rw.groups.find((x) => x.event.key === 'ipay2028-negotiated-prices'); return { cls: g.cls, repeats: g.repeats, event_date: g.event.event_date.date }; });
check('5b', '新证据（11-25 ZIP）保留在主事件下且标“不改变判断”', 'change zip', { type: 'evidence', changes_judgment: false },
  () => { const c = ipay.changes.find((x) => x.date === '2026-11-25' && x.type === 'evidence'); return { type: c.type, changes_judgment: c.changes_judgment }; });
check('5c', '截止后修改（12-01 12:05 ET）不计入', 'change published_at 2026-12-01T17:05Z', false,
  () => C.todayView(REAL, RA).confirmed.concat(C.todayView(REAL, RA).pending).some((x) => x.event.key === 'ipay2028-negotiated-prices'));
check('5d', '解释影响：分析链六步齐全', 'analysis', true, () => ['fact', 'prior', 'delta', 'mechanism', 'implication', 'next_check'].every((k) => ipay.analysis[k]));
check('5e', '定位原文：Trulicity 主张链接 CMS 事实表并给出表格定位', 'claim c3', ['https://www.cms.gov/files/document/fact-sheet-negotiated-prices-ipay-2028.pdf', true],
  () => { const c = ipay.claims.find((x) => x.text.includes('Trulicity')); return [store.sources[c.source_ids[0]].url, /价格表/.test(c.locator)]; });
const brief = C.makeBrief([ipay], store.sources, { date: '2026-12-01', label: '2026-12-01 07:00' }, 'exec');
check('5f', '提取简报：含来源 URL、日期、不确定性与易误读点', 'makeBrief(exec)', [true, true, true, true],
  () => [brief.includes('fact-sheet-negotiated-prices-ipay-2028.pdf'), brief.includes('2026-11-23'), brief.includes('不确定性：'), brief.includes('易误读：')]);
const caseNote = C.makeBrief([ipay], store.sources, { date: '2026-12-01' }, 'case');
check('5g', 'MBA 案例笔记含此前状态、讨论问题', 'makeBrief(case)', [true, true], () => [caseNote.includes('此前状态：'), caseNote.includes('讨论问题：')]);

// ⑥ repeat import, partial failure, retry
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-test-'));
const load = (f) => P.loadBatchFiles([path.join(FIX, f)]);
let st = P.emptyStore();
const r1 = P.ingest(st, load('batch-a.json'), { now: '2026-12-01T13:00:00Z', runId: 'T1' });
const r2 = P.ingest(st, load('batch-a.json'), { now: '2026-12-01T13:05:00Z', runId: 'T2' });
check('6a', '重复导入同一批次为空操作，记录数不变、无新修订', 'batch-a 导入两次', { r2: 'success', batch: 'noop', events: 2, revisions: 2 },
  () => ({ r2: r2.status, batch: r2.batches[0].status, events: r2.totals.events, revisions: r2.totals.revisions }));
const sameContentNewId = JSON.parse(fs.readFileSync(path.join(FIX, 'batch-a.json'), 'utf8')); sameContentNewId.batch_id = 'FX-A-REEXPORT';
const r2b = P.ingest(st, [sameContentNewId], { now: '2026-12-01T13:06:00Z', runId: 'T2b' });
check('6b', '换批次 ID 的相同内容再导入：不新建事件、不产生修订、ID 稳定', 'batch-a 内容 + 新 batch_id', { created: 0, updated: 0, unchanged: 2, revisions: 2 },
  () => ({ created: r2b.batches[0].created, updated: r2b.batches[0].updated, unchanged: r2b.batches[0].unchanged, revisions: r2b.totals.revisions }));
const lfsBefore = P.lastFullSuccess(st).run_id;
const r3 = P.ingest(st, load('batch-b-partial.json'), { now: '2026-12-01T14:00:00Z', runId: 'T3' });
check('6c', '部分失败：坏记录被跳过，好记录写入，运行状态 partial', 'batch-b（1 条 evidence="Z" 非法 + 1 条有效更新 + 1 条新增）', { status: 'partial', errors: 1, created: 1, updated: 1, events: 3 },
  () => ({ status: r3.status, errors: r3.batches[0].errors.length, created: r3.batches[0].created, updated: r3.batches[0].updated, events: r3.totals.events }));
check('6d', '部分失败不更新“最近完整成功”', 'lastFullSuccess', lfsBefore, () => P.lastFullSuccess(st).run_id);
const r4 = P.ingest(st, load('batch-b-fixed.json'), { now: '2026-12-01T14:30:00Z', runId: 'T4' });
const evC = Object.values(st.events).find((e) => e.key === 'FX-C');
const evA = Object.values(st.events).find((e) => e.key === 'FX-A');
check('6e', '重试后成功，补入被跳过的记录，已写入记录不重复', 'batch-b-fixed（同 batch_id，修正后）', { status: 'success', created: 1, updated: 0, unchanged: 2, events: 4 },
  () => ({ status: r4.status, created: r4.batches[0].created, updated: r4.batches[0].updated, unchanged: r4.batches[0].unchanged, events: r4.totals.events }));
check('6f', '修订历史：FX-A 两个版本（首次录入 + 新证据），FX-C 一个版本', 'revisions', { A: [1, 2], A_note: '追加新证据', C: [1] },
  () => ({ A: evA.revisions.map((r) => r.rev), A_note: evA.revisions[1].note, C: evC.revisions.map((r) => r.rev) }));
check('6g', '追加新证据后主事件 ID 不变', 'FX-A id', P.sid('EVT', 'event:FX-A'), () => evA.id);
check('6h', '最近完整成功时间更新为重试运行', 'lastFullSuccess', 'T4', () => P.lastFullSuccess(st).run_id);
check('6i', '覆盖区间取各批次并集', 'run.coverage', { from: '2026-11-20', to: '2026-12-01' }, () => r4.coverage && { from: [r1.coverage.from, r4.coverage.from].sort()[0], to: r4.coverage.to });
const r5 = P.ingest(st, [{ __file: 'broken.json', __error: 'unreadable: Unexpected token' }], { now: '2026-12-01T15:00:00Z', runId: 'T5' });
check('6j', '整批不可读 → failed，数据不变', 'broken.json', { status: 'failed', events: 4 }, () => ({ status: r5.status, events: r5.totals.events }));
fs.writeFileSync(path.join(tmp, 'store.json'), JSON.stringify(st, null, 2));

// ⑦ R03: since-last-brief classification (weekend), verified lead, prep split, briefs, frozen R02
const prevFri = '2026-12-04T10:05:00Z', curMon = '2026-12-07T10:05:00Z';
const mk = (key, firstAt, ch) => ({ id: 'EVT-' + key, key, title: key, event_date: { date: ch.date }, revisions: [{ rev: 1, at: firstAt }], changes: [ch], claims: [], key_dates: [] });
const SL = [
  mk('SAT-NEW', '2026-12-07T10:04:00Z', { id: 'c1', date: '2026-12-05', type: 'new', recorded_at: '2026-12-07T10:04:00Z' }),
  mk('OLD-UPD', '2026-11-20T10:00:00Z', { id: 'c2', date: '2026-12-06', type: 'new', recorded_at: '2026-12-07T10:04:00Z' }),
  mk('BACKFILL', '2026-12-07T10:04:00Z', { id: 'c3', date: '2024-09-26', type: 'new', recorded_at: '2026-12-07T10:04:00Z' }),
  mk('REPEAT', '2026-11-20T10:00:00Z', { id: 'c4', date: '2026-12-06', type: 'repeat', recorded_at: '2026-12-07T10:04:00Z' }),
  mk('LEAD', '2026-12-07T10:04:00Z', { id: 'c5', date: '2026-12-07', type: 'pending', recorded_at: '2026-12-07T10:04:00Z' }),
  mk('BEFORE', '2026-12-03T10:00:00Z', { id: 'c6', date: '2026-12-03', type: 'new', recorded_at: '2026-12-03T10:00:00Z' }),
];
const sl = C.sinceLastView(SL, prevFri, curMon);
check('7a', '周一晨报：周六发生的新事件计“新事件”且保留真实日期 12-05', 'SAT-NEW change 12-05，周一收录', ['new', '2026-12-05'],
  () => { const x = sl.items.find((i) => i.event.key === 'SAT-NEW'); return [x.kind, x.date]; });
check('7b', '已有事件的新变化 → “已有事件实质修订”；早于上期的旧事 → “旧事补录”', 'OLD-UPD / BACKFILL', ['substantive', 'backfill'],
  () => ['OLD-UPD', 'BACKFILL'].map((k) => sl.items.find((i) => i.event.key === k).kind));
check('7c', '五类计数，且上期之前收录的不算', 'counts', { new: 1, substantive: 1, backfill: 1, repeat: 1, pending: 1, evidence: 0 }, () => sl.counts);
const LA = { date: '2026-12-01', cutoffISO: '2026-12-01T22:06:34Z' };
check('7d', '首页头条只选已核实变化：Oxbryta 入选，UHC（时刻未证实、旧基线未核实）不入选', 'leadPick(real)', ['oxbryta-nda-withdrawal', false],
  () => { const l = C.leadPick(REAL, LA); const uhc = REAL.find((e) => e.key === 'uhc-dec-2026-bulletin'); return [l.pick && l.pick.event.key, uhc.changes.some((c) => C.leadEligible(uhc, c, LA))]; });
check('7e', '头条带原文深链与旧版对照', 'Oxbryta proof/prior_proof', [true, true],
  () => { const ch = C.leadPick(REAL, LA).pick.change; return [/federalregister\.gov.*#:~:text=Approval/.test(ch.proof.url), /fda\.gov/.test(ch.prior_proof.url)]; });
const pv = C.prepView(REAL, LA, 90);
check('7f', '准备时间线：今天生效 / 90 天已定案 / 提案·预计·待批准·月份精度分开', 'prepView', [true, true, true, true],
  () => [pv.today.every((r) => r.date.date === '2026-12-01'), pv.final90.some((r) => r.event.key === 'esi-2027-npf-exclusions'),
    pv.tentative.some((r) => r.event.key === 'ms-medicaid-pdl-2027'), pv.tentative.some((r) => r.event.key === 'amgen-opdivo-biosimilar-settlement' && r.precision === 'month')]);
check('7g', '准备项写明谁、准备什么、何时前', 'ESI 2027-01-01', true,
  () => { const r = pv.final90.find((x) => x.event.key === 'esi-2027-npf-exclusions'); return !!(r.prep.who && r.prep.what && r.prep.by && !r.prep.derived); });
const ox = REAL.find((e) => e.key === 'oxbryta-nda-withdrawal');
const eb = C.makeBrief([ox], store.sources, { date: '2026-12-01', label: '2026-12-01 17:06' }, 'exec');
const cb = C.makeBrief([ox], store.sources, { date: '2026-12-01', label: '2026-12-01 17:06' }, 'case');
check('7h', '主管简报：谁要采取什么行动 + 原文 + 日期分列 + 不确定性', 'makeBrief(exec, Oxbryta)', [true, true, true, true, true],
  () => [eb.includes('谁需要采取什么行动'), eb.includes('核对原文：'), eb.includes('最早可证明公开'), eb.includes('不确定性：'), eb.includes('旧版对照：')]);
check('7i', 'MBA 课堂笔记：可用证据讨论的问题 + 原文 + 不确定性', 'makeBrief(case, Oxbryta)', [true, true, true],
  () => [cb.includes('课堂讨论问题：') && cb.includes('可用证据：'), cb.includes('federalregister.gov'), cb.includes('不确定性：')]);
check('7j', '判断更正留痕：原判断、新判断、原因与新证据', 'Oxbryta corrections', [true, 2],
  () => [!!(ox.corrections[0].before && ox.corrections[0].after && ox.corrections[0].evidence.length), ox.impact]);
const R02P = path.join(__dirname, '..', '..', 'data', 'r02-snapshot', 'store.json');
check('7k', 'R02 固定快照保留原判断（Oxbryta 影响 3），与现行数据分开', 'data/r02-snapshot/store.json', fs.existsSync(R02P) ? 3 : 'n/a(standalone)',
  () => (fs.existsSync(R02P) ? Object.values(JSON.parse(fs.readFileSync(R02P, 'utf8')).events).find((e) => e.key === 'oxbryta-nda-withdrawal').impact : 'n/a(standalone)'));

const summary = { ran_at: new Date().toISOString(), node: process.version, total: results.length, pass: results.filter((r) => r.status === 'PASS').length, fail: results.filter((r) => r.status === 'FAIL').length };
fs.mkdirSync(QA, { recursive: true });
fs.writeFileSync(path.join(QA, 'test-results.json'), JSON.stringify({ summary, results }, null, 2));
console.log(`\n${summary.pass}/${summary.total} passed`);
process.exitCode = summary.fail ? 1 : 0;
