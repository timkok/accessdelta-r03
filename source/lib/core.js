/* AccessDelta core logic — shared by pipeline (Node), site (browser) and tests.
 * Pure functions only. All calendar logic is in America/New_York.
 * Dates are strings: 'YYYY-MM-DD' (day precision) or 'YYYY-MM' (month precision).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ADCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TZ = 'America/New_York';

  // ---------- date helpers ----------
  function etDate(instant) {
    // instant: Date or ISO string -> 'YYYY-MM-DD' in America/New_York
    const d = instant instanceof Date ? instant : new Date(instant);
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
    const g = (t) => parts.find((p) => p.type === t).value;
    return `${g('year')}-${g('month')}-${g('day')}`;
  }
  function etTime(instant) {
    const d = instant instanceof Date ? instant : new Date(instant);
    return new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  }
  function addDays(ymd, n) {
    const [y, m, d] = ymd.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1, d + n));
    return t.toISOString().slice(0, 10);
  }
  function diffDays(a, b) { // b - a in days, both YYYY-MM-DD
    const pa = a.split('-').map(Number), pb = b.split('-').map(Number);
    return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
  }
  function precisionOf(s) { return /^\d{4}-\d{2}-\d{2}$/.test(s) ? 'day' : /^\d{4}-\d{2}$/.test(s) ? 'month' : /^\d{4}$/.test(s) ? 'year' : 'unknown'; }
  function rangeOf(s) { // [first day, last day] covered by a date at its precision
    const p = precisionOf(s);
    if (p === 'day') return [s, s];
    if (p === 'month') {
      const [y, m] = s.split('-').map(Number);
      const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
      return [`${s}-01`, last];
    }
    if (p === 'year') return [`${s}-01-01`, `${s}-12-31`];
    return [null, null];
  }
  // Does date s (any precision) overlap [from, to]? Returns 'in' | 'partial' | 'out'
  function overlap(s, from, to) {
    const [a, b] = rangeOf(s);
    if (!a) return 'out';
    if (b < from || a > to) return 'out';
    if (a >= from && b <= to) return 'in';
    return 'partial';
  }
  function fmtDate(s) {
    const p = precisionOf(s);
    if (p === 'day') return s;
    if (p === 'month') return `${s}（仅精确到月）`;
    if (p === 'year') return `${s}（仅精确到年）`;
    return s || '未知';
  }

  // ---------- vocabularies ----------
  const CHANGE_TYPES = {
    new: { label: '新进展', rank: 4 },
    substantive: { label: '实质更新', rank: 3 },
    pending: { label: '待核实', rank: 2 },
    repeat: { label: '仅重复报道', rank: 1 },
    evidence: { label: '新增证据（不改变判断）', rank: 0 },
  };
  const STATUS = {
    final: '已定案', proposed: '提案', pending_approval: '待批准', announced: '已公布（非规则）',
    agreement: '协议/和解', litigation: '诉讼中', unverified: '状态未证实', background: '背景（已生效）',
  };
  const EVIDENCE = {
    A: '官方原文已核对', B: '原文部分核对或企业/计划披露', C: '仅二手来源', D: '无法访问/未证实',
  };
  const DATE_KINDS = {
    event: '事件日', announced: '公告日', published: '刊登/发布日', effective: '规则生效日',
    payment_start: '支付/价格适用起', payment_end: '支付/价格适用止', comment_close: '意见截止',
    deadline: '执行截止', contract_year: '合同/计划年度', launch: '上市日',
  };
  const FORWARD_KINDS = ['effective', 'payment_start', 'payment_end', 'comment_close', 'deadline', 'contract_year', 'launch'];

  // ---------- core classification ----------
  // asOf: { date:'YYYY-MM-DD' (ET), cutoffISO?: string }  cutoff limits which changes are eligible.
  function eligibleChange(ch, asOf) {
    if (ch.excluded_reason) return false;
    if (asOf.cutoffISO && ch.published_at && ch.published_at > asOf.cutoffISO) return false;
    // A change dated after asOf day is not yet known.
    const [a] = rangeOf(ch.date);
    return a && a <= asOf.date;
  }

  // In snapshot mode a same-day item whose publication time cannot be shown to precede the cutoff is "pending".
  function effType(ch, asOf) { return ch.time_unverified && asOf.cutoffISO && (ch.type === 'new' || ch.type === 'substantive') ? 'pending' : ch.type; }

  // TODAY: changes whose real-world change date == asOf.date and are new/substantive.
  // Ingest time (recorded_at) is deliberately ignored: backfills never become "today".
  function todayView(events, asOf) {
    const confirmed = [], pending = [], backfilledToday = [];
    for (const e of events) {
      for (const ch of e.changes || []) {
        if (!eligibleChange(ch, asOf)) continue;
        const isToday = precisionOf(ch.date) === 'day' && ch.date === asOf.date;
        if (isToday && (ch.type === 'new' || ch.type === 'substantive')) {
          (effType(ch, asOf) === 'pending' ? pending : confirmed).push({ event: e, change: ch });
        } else if (isToday && ch.type === 'pending') {
          pending.push({ event: e, change: ch });
        } else if (!isToday && ch.recorded_at && etDate(ch.recorded_at) === asOf.date) {
          backfilledToday.push({ event: e, change: ch });
        }
      }
    }
    return { confirmed, pending, backfilledToday };
  }

  // WEEK: 7 ET calendar days ending asOf.date (inclusive). Groups by main event; one count per event.
  function weekView(events, asOf) {
    const to = asOf.date, from = addDays(to, -6);
    const groups = [], imprecise = [];
    for (const e of events) {
      const elig = (e.changes || []).filter((ch) => eligibleChange(ch, asOf));
      // Only changes whose whole date range lies inside the window count; month/year-precision
      // dates that merely overlap are listed separately and never counted as news.
      const inWin = elig.filter((ch) => overlap(ch.date, from, to) === 'in');
      for (const ch of elig) if (overlap(ch.date, from, to) === 'partial' && ch.type !== 'repeat') imprecise.push({ event: e, change: ch });
      if (!inWin.length) continue;
      // event class = the strongest non-evidence change type in window
      let cls = null;
      for (const ch of inWin) {
        const t = effType(ch, asOf);
        if (t === 'evidence') continue;
        if (!cls || CHANGE_TYPES[t].rank > CHANGE_TYPES[cls].rank) cls = t;
      }
      if (!cls) cls = 'evidence';
      groups.push({ event: e, cls, changes: inWin, repeats: inWin.filter((c) => c.type === 'repeat').length });
    }
    const counts = { new: 0, substantive: 0, pending: 0, repeat: 0, evidence: 0 };
    for (const g of groups) counts[g.cls]++;
    const reportCount = groups.reduce((n, g) => n + g.repeats, 0);
    // scheduled status transitions (pre-announced effective dates) are shown but not counted as news
    const scheduled = [];
    for (const e of events) for (const d of e.key_dates || []) {
      if (d.kind === 'effective' && precisionOf(d.date) === 'day' && d.date >= from && d.date <= to) scheduled.push({ event: e, date: d });
    }
    groups.sort((a, b) => CHANGE_TYPES[b.cls].rank - CHANGE_TYPES[a.cls].rank || priorityScore(b.event, asOf).score - priorityScore(a.event, asOf).score);
    return { from, to, groups, counts, eventCount: groups.length, reportCount, scheduled, imprecise, partialToday: true };
  }

  // UPCOMING: forward dates within [asOf, asOf+days]. Month-precision dates are included when the month overlaps.
  function upcomingView(events, asOf, days = 90) {
    const from = asOf.date, to = addDays(from, days);
    const rows = [];
    for (const e of events) for (const d of e.key_dates || []) {
      if (!FORWARD_KINDS.includes(d.kind)) continue;
      const ov = overlap(d.date, from, to);
      if (ov === 'out') continue;
      const [start] = rangeOf(d.date);
      rows.push({
        event: e, date: d, sortKey: start < from ? from : start,
        precision: precisionOf(d.date), today: precisionOf(d.date) === 'day' && d.date === from,
        daysAway: precisionOf(d.date) === 'day' ? diffDays(from, d.date) : null,
        isFinal: (d.status || e.policy_status) === 'final' || (d.status || e.policy_status) === 'background',
        partialOverlap: ov === 'partial',
      });
    }
    rows.sort((a, b) => (a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0) || (a.precision === 'day' ? -1 : 1));
    return { from, to, rows, todayEffective: rows.filter((r) => r.today && (r.date.kind === 'effective' || r.date.kind === 'payment_start')) };
  }

  const EV_GAP = { A: 0, B: 1, C: 2, D: 3 };
  const EV_W = { A: 2, B: 1.5, C: 1, D: 0.5 };
  function nearestForward(e, asOf) {
    let best = null;
    for (const d of e.key_dates || []) {
      if (!FORWARD_KINDS.includes(d.kind)) continue;
      const [a, b] = rangeOf(d.date);
      if (!a || b < asOf.date) continue;
      const n = Math.max(0, diffDays(asOf.date, a));
      if (best === null || n < best.days) best = { days: n, d };
    }
    return best;
  }
  function urgencyPts(days) { return days == null ? 0 : days <= 0 ? 4 : days <= 14 ? 3 : days <= 45 ? 2 : days <= 90 ? 1 : 0; }

  // Priority for "what to read first": impact, urgency, evidence, recency of change. Returns reasons.
  function priorityScore(e, asOf) {
    const reasons = [];
    const impact = e.impact || 1;
    let score = impact * 2;
    reasons.push(`商业影响 ${impact}/5`);
    const nf = nearestForward(e, asOf);
    const u = urgencyPts(nf ? nf.days : null);
    score += u;
    if (nf) reasons.push(nf.days === 0 ? `今天到期/生效：${DATE_KINDS[nf.d.kind]}` : `${nf.days} 天后：${DATE_KINDS[nf.d.kind]}（${nf.d.date}）`);
    const w = weekClass(e, asOf);
    if (w === 'new') { score += 3; reasons.push('近 7 天新进展'); }
    else if (w === 'substantive') { score += 2.5; reasons.push('近 7 天实质更新'); }
    else if (w === 'pending') { score += 1; reasons.push('近 7 天出现待核实信息'); }
    score += EV_W[e.evidence] || 0;
    reasons.push(`证据：${EVIDENCE[e.evidence] || '未评级'}`);
    return { score: Math.round(score * 10) / 10, reasons };
  }
  function weekClass(e, asOf) {
    const to = asOf.date, from = addDays(to, -6);
    let cls = null;
    for (const ch of e.changes || []) {
      const t = effType(ch, asOf);
      if (!eligibleChange(ch, asOf) || overlap(ch.date, from, to) !== 'in' || t === 'evidence') continue;
      if (!cls || CHANGE_TYPES[t].rank > CHANGE_TYPES[cls].rank) cls = t;
    }
    return cls;
  }

  function priorityView(events, asOf, n = 5) {
    return events
      .map((e) => ({ event: e, ...priorityScore(e, asOf) }))
      .filter((x) => x.event.policy_status !== 'background' || urgencyPts((nearestForward(x.event, asOf) || {}).days) >= 3)
      .sort((a, b) => b.score - a.score)
      .slice(0, n);
  }

  function uncertaintyView(events, asOf, n = 6) {
    return events
      .filter((e) => e.uncertainty && e.uncertainty.missing)
      .map((e) => {
        const nf = nearestForward(e, asOf);
        const s = (e.impact || 1) * 2 + (EV_GAP[e.evidence] || 0) * 1.5 + urgencyPts(nf ? nf.days : null) + (e.uncertainty.conflict ? 1.5 : 0);
        return { event: e, score: Math.round(s * 10) / 10, nf };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, n);
  }


  // ---------- R03: verified lead, since-last-brief, prep timeline ----------
  // A lead must be a verified change: official/disclosed evidence (A, or B with a verified baseline),
  // not auto-discovered, not time-unverified, with explicit old/new conditions and a proof link.
  function leadEligible(e, ch, asOf) {
    if (e.auto || !(e.evidence === 'A' || (e.evidence === 'B' && (e.analysis || {}).baseline_verified !== false))) return false;
    if (!eligibleChange(ch, asOf) || !(ch.type === 'new' || ch.type === 'substantive')) return false;
    if (ch.time_unverified || !ch.from || !ch.to || !ch.proof || !ch.proof.url) return false;
    return true;
  }
  function leadPick(events, asOf, windowDays = 7) {
    const to = asOf.date, from = addDays(to, -(windowDays - 1));
    const cands = [];
    for (const e of events) for (const ch of e.changes || []) {
      if (!leadEligible(e, ch, asOf) || overlap(ch.date, from, to) !== 'in') continue;
      const p = priorityScore(e, asOf);
      cands.push({ event: e, change: ch, score: p.score + (ch.date === to ? 2 : 0), reasons: p.reasons });
    }
    cands.sort((a, b) => b.score - a.score || (a.change.date < b.change.date ? 1 : -1));
    return { pick: cands[0] || null, considered: cands.length, from, to };
  }

  // SINCE LAST BRIEF: what we learned between the previous edition's cutoff and this one (by recorded_at),
  // each item keeps its real-world date. Backfill = real date earlier than the previous edition's ET date.
  const SINCE_TYPES = { new: '新事件', substantive: '已有事件实质修订', backfill: '旧事补录', repeat: '重复报道', pending: '待核实线索', evidence: '新增证据（不改判断）' };
  function sinceLastView(events, prevISO, curISO) {
    const prevDate = prevISO ? etDate(prevISO) : null;
    const items = [];
    const inWin = (t) => t && (!prevISO || t > prevISO) && (!curISO || t <= curISO);
    for (const e of events) {
      const firstRev = (e.revisions || [])[0];
      const createdNow = firstRev && inWin(firstRev.at);
      for (const ch of e.changes || []) {
        if (!inWin(ch.recorded_at) || ch.excluded_reason) continue;
        let k = ch.type;
        if ((k === 'new' || k === 'substantive') && prevDate && rangeOf(ch.date)[1] < prevDate) k = 'backfill';
        if (k === 'new' && !createdNow) k = 'substantive'; // a new development on an event we already tracked
        items.push({ kind: k, event: e, change: ch, date: ch.date });
      }
      for (const r of e.revisions || []) {
        if (r.kind === 'substantive' && inWin(r.at)) items.push({ kind: 'substantive', event: e, revision: r, date: etDate(r.at) });
      }
    }
    const counts = Object.fromEntries(Object.keys(SINCE_TYPES).map((k) => [k, 0]));
    const seen = new Set();
    for (const it of items) { const key = it.kind + '|' + it.event.id; if (!seen.has(key)) { seen.add(key); counts[it.kind]++; } }
    const rank = { new: 6, substantive: 5, backfill: 4, pending: 3, evidence: 2, repeat: 1 };
    items.sort((a, b) => rank[b.kind] - rank[a.kind] || (a.date < b.date ? 1 : -1));
    return { prevISO, curISO, items, counts, total: seen.size };
  }

  // PREP: today-effective vs final-within-90d vs not-final (proposed / estimated / month-precision / pending approval).
  function prepFor(e, d) {
    const p = (e.prep || []).find((x) => x.date === d.date && (!x.kind || x.kind === d.kind));
    if (p) return p;
    return { who: (e.audiences || []).slice(0, 2).join('、') || '相关团队', what: (e.analysis || {}).next_check || '核对原文条款', by: d.date, derived: true };
  }
  function prepView(events, asOf, days = 90) {
    const up = upcomingView(events, asOf, days);
    const isFinalRow = (r) => r.isFinal && !r.date.estimated && r.precision === 'day';
    const today = up.rows.filter((r) => r.today && isFinalRow(r));
    const final90 = up.rows.filter((r) => !r.today && isFinalRow(r));
    const tentative = up.rows.filter((r) => !isFinalRow(r));
    const add = (r) => ({ ...r, prep: prepFor(r.event, r.date) });
    return { from: up.from, to: up.to, today: today.map(add), final90: final90.map(add), tentative: tentative.map(add) };
  }

  // ---------- filtering ----------
  const EMPTY_FILTER = { q: '', cls: '', topic: '', audience: '', evidence: '', status: '', company: '', product: '', payer: '', dateFrom: '', dateTo: '', sort: 'priority' };
  function allDates(e) { return [e.event_date && e.event_date.date, ...(e.key_dates || []).map((d) => d.date), ...(e.changes || []).map((c) => c.date)].filter(Boolean); }
  function haystack(e) {
    return [e.id, e.title, e.summary, ...(e.topics || []), ...(e.companies || []), ...(e.products || []), ...(e.payers || []), ...(e.channels || []),
      ...(e.claims || []).map((c) => c.text), ...(e.changes || []).map((c) => c.summary)].join(' ').toLowerCase();
  }
  function applyFilters(events, f, asOf) {
    const q = (f.q || '').trim().toLowerCase();
    const terms = q ? q.split(/\s+/) : [];
    let out = events.filter((e) => {
      if (terms.length && !terms.every((t) => haystack(e).includes(t))) return false;
      if (f.cls) { const c = weekClass(e, asOf) || 'none'; if (c !== f.cls) return false; }
      if (f.topic && !(e.topics || []).includes(f.topic)) return false;
      if (f.audience && !(e.audiences || []).includes(f.audience)) return false;
      if (f.evidence && e.evidence !== f.evidence) return false;
      if (f.status && e.policy_status !== f.status) return false;
      if (f.company && !(e.companies || []).includes(f.company)) return false;
      if (f.product && !(e.products || []).includes(f.product)) return false;
      if (f.payer && !(e.payers || []).includes(f.payer)) return false;
      if (f.dateFrom || f.dateTo) {
        const from = f.dateFrom || '0000-01-01', to = f.dateTo || '9999-12-31';
        if (!allDates(e).some((d) => overlap(d, from, to) !== 'out')) return false;
      }
      return true;
    });
    const sorters = {
      priority: (a, b) => priorityScore(b, asOf).score - priorityScore(a, asOf).score,
      recent: (a, b) => (rangeOf(b.event_date.date)[0] > rangeOf(a.event_date.date)[0] ? 1 : -1),
      upcoming: (a, b) => ((nearestForward(a, asOf) || { days: 1e9 }).days - (nearestForward(b, asOf) || { days: 1e9 }).days),
    };
    out = out.slice().sort(sorters[f.sort] || sorters.priority);
    return out;
  }
  const SORT_REASON = {
    priority: '按优先分排序：商业影响×2 + 时间紧迫性（距最近生效/截止日）+ 近 7 天变化类型 + 证据强度',
    recent: '按事件日由近到远排序（月份精度按该月第一天计）',
    upcoming: '按距离最近的前瞻日期（生效、支付期、截止）由近到远排序',
  };
  function facetValues(events, key) {
    const s = new Map();
    for (const e of events) for (const v of e[key] || []) s.set(v, (s.get(v) || 0) + 1);
    return [...s.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }

  // ---------- briefs ----------
  function srcLine(s) { return `${s.publisher}，《${s.title}》，${fmtDate(s.pub_date)}${s.locator ? `，${s.locator}` : ''}。${s.url}`; }
  function mainChange(e) {
    const cs = (e.changes || []).filter((c) => c.proof && c.proof.url);
    return cs.length ? cs[cs.length - 1] : [...(e.changes || [])].reverse().find((c) => c.from || c.to) || null;
  }
  function dateLines(e, ch) {
    const kd = (k) => (e.key_dates || []).filter((d) => d.kind === k).map((d) => fmtDate(d.date)).join('、');
    const out = [];
    if (kd('announced')) out.push(`公告/归档日 ${kd('announced')}`);
    if (ch && ch.earliest_public_at) out.push(`最早可证明公开 ${ch.earliest_public_at}`);
    out.push(`事件日 ${fmtDate(e.event_date.date)}`);
    if (kd('effective')) out.push(`生效日 ${kd('effective')}`);
    if (kd('payment_start')) out.push(`价格/支付适用起 ${kd('payment_start')}`);
    if (ch && ch.recorded_at) out.push(`本站首次收录 ${ch.recorded_at.slice(0, 16)}Z`);
    return out.join('；');
  }
  function makeBrief(selected, sourcesById, asOf, mode) {
    const L = [];
    const head = mode === 'case' ? 'MBA 课堂笔记' : '主管简报';
    L.push(`${head}｜美国 market access 动态（资料截止 ${asOf.label || asOf.date} 美东）`);
    L.push('');
    selected.forEach((e, i) => {
      const a = e.analysis || {}, ch = mainChange(e);
      L.push(`${i + 1}. ${e.title}  [${e.id}]`);
      L.push(`   状态：${STATUS[e.policy_status] || e.policy_status}｜证据：${e.evidence}（${EVIDENCE[e.evidence]}）`);
      L.push(`   日期：${dateLines(e, ch)}`);
      if (ch && (ch.from || ch.to)) L.push(`   旧条件 → 新条件：${ch.from || '—'} → ${ch.to || ch.summary}`);
      if (mode === 'case') {
        L.push(`   事实：${a.fact}`);
        L.push(`   此前状态：${a.prior}${a.baseline_verified === false ? '（旧基线未能独立核实）' : ''}`);
        L.push(`   机制：${a.mechanism}`);
        L.push(`   商业含义（推断）：${a.implication}`);
        L.push(`   课堂讨论问题：${a.discussion || '该变化对不同渠道（Medicare / Medicaid / Commercial）的定价与准入策略意味着什么？'}`);
        if (a.discussion_evidence) L.push(`   可用证据：${a.discussion_evidence}`);
      } else {
        L.push(`   变化：${a.delta}`);
        const acts = e.actions || [];
        if (acts.length) { L.push('   谁需要采取什么行动：'); acts.forEach((x) => L.push(`   - ${x.who}：${x.action}${x.by ? `（${x.by} 前）` : ''}`)); }
        else L.push(`   下一步：${a.next_check}`);
        L.push(`   对我们意味着（推断）：${a.implication}`);
      }
      if (e.uncertainty) L.push(`   不确定性：${e.uncertainty.missing}（受影响判断：${e.uncertainty.decision_at_risk}）`);
      if (e.misread) L.push(`   易误读：${e.misread}`);
      if (ch && ch.proof) L.push(`   核对原文：${ch.proof.label || ''} ${ch.proof.locator || ''} ${ch.proof.url}`.replace(/\s+/g, ' ').trim());
      if (ch && ch.prior_proof) L.push(`   旧版对照：${ch.prior_proof.label || ''} ${ch.prior_proof.locator || ''} ${ch.prior_proof.url}`.replace(/\s+/g, ' ').trim());
      const sids = [...new Set((e.claims || []).flatMap((c) => c.source_ids))].slice(0, 4);
      sids.forEach((sid) => { const s = sourcesById[sid]; if (s) L.push(`   来源：${srcLine(s)}`); });
      (e.corrections || []).forEach((c) => L.push(`   更正记录（${c.round}）：原判断“${c.before}” → 现判断“${c.after}”；原因：${c.reason}`));
      L.push('');
    });
    L.push('注：标注“推断”的内容为分析判断，非来源原文；无法证明实际支付、销量或患者可及性时已保留不确定性。');
    return L.join('\n');
  }

  return {
    TZ, etDate, etTime, addDays, diffDays, precisionOf, rangeOf, overlap, fmtDate,
    CHANGE_TYPES, STATUS, EVIDENCE, DATE_KINDS, FORWARD_KINDS, EMPTY_FILTER, SORT_REASON,
    effType, todayView, weekView, upcomingView, priorityScore, priorityView, uncertaintyView, weekClass, nearestForward,
    applyFilters, facetValues, makeBrief, srcLine, mainChange, dateLines,
    leadEligible, leadPick, sinceLastView, SINCE_TYPES, prepView, prepFor,
  };
});
