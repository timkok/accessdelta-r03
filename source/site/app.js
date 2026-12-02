/* AccessDelta UI. Views: home (#), event detail (#evt-xxxxxxxx), brief (#brief).
 * Filter state lives in memory (and localStorage when available), never in the hash, so returning keeps it. */
(function () {
  'use strict';
  const C = window.ADCore;
  const D = window.AD_DATA;
  let EVENTS = D.events, SRC = D.sources, byId = {};
  function setData() {
    // R01 mode restores the frozen R01 store exactly; other modes use the current store.
    // R01 / R02 modes restore each round's frozen store exactly; live mode uses the current store.
    const frozen = (state.mode === 'r01' && D.r01) || (state.mode === 'r02' && D.r02) || null;
    EVENTS = frozen ? frozen.events : D.events;
    SRC = frozen ? Object.assign({}, D.sources, frozen.sources) : D.sources;
    byId = Object.fromEntries(EVENTS.map((e) => [e.id, e]));
  }
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem('ad.' + k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('ad.' + k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
  };

  const state = {
    mode: ['live', 'r02', 'r01'].includes(store.get('mode', 'live')) ? store.get('mode', 'live') : 'live',
    filter: Object.assign({}, C.EMPTY_FILTER, store.get('filter', {})),
    selected: new Set(store.get('selected', [])),
    briefMode: 'exec',
    lastListScroll: 0,
  };
  function asOf() {
    if (state.mode === 'r02') return D.snapshot;
    if (state.mode === 'r01') return D.r01_snapshot;
    // Live views are computed as of the data cutoff of the last real run, not the visitor's clock,
    // so an un-updated morning shows yesterday's edition labelled as such instead of an empty "today".
    const wr = (D.watch || {}).last_run;
    // a gap-fill run only re-checks the failed sources, so coverage for everything is the complete-check cutoff
    const iso = wr ? (wr.mode === 'gap_fill' ? (D.watch.last_complete_cutoff || wr.started_at) : wr.started_at) : D.snapshot.cutoffISO;
    return { date: C.etDate(iso), label: `${C.etDate(iso)} ${C.etTime(iso)}`, cutoffISO: iso, live: true };
  }
  function staleInfo() {
    if (state.mode !== 'live') return null;
    const a = asOf(), today = C.etDate(new Date());
    return today > a.date ? { today, dataDate: a.date } : null;
  }
  const hashFor = (id) => '#' + id.toLowerCase();
  const idFromHash = (h) => (/^#evt-[0-9a-f]{8}$/.test(h) ? 'EVT-' + h.slice(5) : null);

  // ---------- small renderers ----------
  const pill = (cls, text) => `<span class="pill ${cls}">${esc(text)}</span>`;
  const statusPill = (s) => pill('p-' + s, C.STATUS[s] || s);
  const evPill = (e) => pill('p-ev-' + e, '证据 ' + e);
  const clsPill = (c) => (c ? pill('p-' + c, C.CHANGE_TYPES[c].label) : '');
  const dateTag = (d) => (C.precisionOf(d) === 'day' ? `<span class="mono">${esc(d)}</span>` : `<span class="mono">${esc(d)}</span> ${pill('p-month', C.precisionOf(d) === 'month' ? '月份精度' : '年份精度')}`);
  const link = (e) => `<a class="t" href="${hashFor(e.id)}">${esc(e.title)}</a>`;
  function srcRef(id, noLoc) {
    const s = SRC[id]; if (!s) return '';
    return `<div class="src">${esc(s.publisher)}｜<a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title)}</a>｜${esc(C.fmtDate(s.pub_date))}${s.locator && !noLoc ? '｜定位：' + esc(s.locator) : ''}${s.access !== 'read' ? '｜' + pill('p-pending', { partial: '部分核读', failed: '无法访问', snippet: '仅检索摘要' }[s.access] || s.access) : ''}</div>`;
  }

  const fmtET = (iso) => (iso ? `${C.etDate(iso)} ${C.etTime(iso)}` : '—');
  // ---------- header ----------
  function renderTop() {
    const a = asOf();
    const w = D.watch || {}, wr = w.last_run;
    const live = state.mode === 'live';
    const dotCls = wr ? (wr.status === 'success' ? 'ok' : wr.status) : '';
    const cutoff = a.cutoffISO;
    const gaps = live ? (D.open_gaps || []) : [];
    const st = staleInfo();
    const ciLink = wr && wr.ci ? `<a href="${esc(wr.ci.url)}" target="_blank" rel="noopener">GitHub Actions #${esc(wr.ci.run_id)}</a>` : '本地运行（无云端回执）';
    const u = wr ? wr.model_usage : null;
    $('#topbar').innerHTML = `
      <div class="brand"><h1>AccessDelta</h1><span class="sub">美国制药准入·定价·报销晨报</span></div>
      ${st ? `<div class="stale" role="status"><b>今天（${esc(st.today)}）的晨报尚未发布。</b>下面是 ${esc(fmtET(cutoff))} ET 截止的上一期内容，“今天”各栏按 ${esc(st.dataDate)} 计算。</div>` : ''}
      <div class="strip" role="group" aria-label="运行状态与观察时点">
        <span class="seg" role="group" aria-label="观察时点">
          <button type="button" id="mode-live" aria-pressed="${live}">最新</button>
          <button type="button" id="mode-r02" aria-pressed="${state.mode === 'r02'}">R02 11:30</button>
          <button type="button" id="mode-r01" aria-pressed="${state.mode === 'r01'}">R01 07:00</button>
        </span>
        <span class="chip">本期内容日 <b class="mono">${esc(a.date)}</b></span>
        <span class="chip">最近公开发布 <b class="mono">${esc(fmtET(D.generated_at))}</b> ET</span>
        <span class="chip">资料截止 <b class="mono">${esc(fmtET(cutoff))}</b> ET</span>
        <span class="chip"><span class="dot ${dotCls}"></span>最近完整核查截止 <b class="mono">${esc(fmtET(live ? w.last_complete_cutoff : cutoff))}</b> ET</span>
        <span class="chip">${!live ? '固定快照（不随更新变化）' : gaps.length ? `<b>本轮缺口 ${gaps.length}</b>：${esc(gaps.map((g) => `${g.label || g.source}（${fmtET(g.from)} 起未核查）`).join('；'))}` : '本轮缺口：无'}</span>
        ${live && wr ? `<span class="chip">已更新 · 运行 <span class="mono">${esc(wr.run_id)}</span>（${esc({ success: '完整', partial: '部分失败', failed: '失败' }[wr.status] || wr.status)}${wr.mode === 'gap_fill' ? '，补缺口' : ''}）· ${ciLink}</span>
        <span class="chip">本次更新模型：${esc(u.model)} · <b class="mono">${u.calls}</b> 次调用 · 输入/输出 <b class="mono">${u.input_tokens}/${u.output_tokens}</b> token</span>` : ''}
      </div>`;
    $('#mode-live').onclick = () => setMode('live');
    $('#mode-r02').onclick = () => setMode('r02');
    $('#mode-r01').onclick = () => setMode('r01');
  }
  function setMode(m) { state.mode = m; store.set('mode', m); render(); }

  // ---------- morning lead: the most important VERIFIED change, with proof and old-version links ----------
  function proofBtns(ch, cls) {
    return `${ch.proof ? `<a class="btn ${cls || 'primary'}" id="lead-proof" href="${esc(ch.proof.url)}" target="_blank" rel="noopener">核对原文：${esc(ch.proof.label || '原文')}</a>` : ''}${ch.prior_proof ? `<a class="btn" id="lead-prior" href="${esc(ch.prior_proof.url)}" target="_blank" rel="noopener">旧版对照：${esc(ch.prior_proof.label || '此前状态')}</a>` : ''}`;
  }
  function leadHTML(a) {
    const L = C.leadPick(EVENTS, a);
    if (!L.pick) return `<section class="lead" aria-labelledby="h-lead"><span class="q">今天先看什么</span><h2 id="h-lead">${esc(L.from)} – ${esc(L.to)} 没有可作为头条的已核实变化</h2><p class="small">头条只选：官方或企业原文已核对、旧条件与新条件都写得出、发布时刻可证明、并附原文定位的变化。</p></section>`;
    const e = L.pick.event, ch = L.pick.change;
    const eff = (e.key_dates || []).filter((d) => d.kind === 'effective' || d.kind === 'payment_start').map((d) => `${d.date}（${C.DATE_KINDS[d.kind]}）`);
    const who = [...(e.products || []), ...(e.payers || []), ...(e.companies || [])].slice(0, 6);
    return `<section class="lead" aria-labelledby="h-lead"><span class="q">今天先看什么 · 已核实</span>
      <h2 id="h-lead">${link(e)}</h2>
      <dl class="lead-dl">
        <dt>涉及</dt><dd>${esc(who.join('、'))}${ch.proof && ch.proof.agency ? `<span class="muted">（原文机构：${esc(ch.proof.agency)}）</span>` : ''}</dd>
        <dt>旧条件</dt><dd>${esc(ch.from)}</dd>
        <dt>新条件</dt><dd>${esc(ch.to)}</dd>
        <dt>生效</dt><dd>${esc(eff.join('；') || ch.date)}</dd>
        <dt>为什么今天看</dt><dd>${esc(e.why_today || (e.analysis || {}).implication || L.pick.reasons.join('；'))}</dd>
      </dl>
      ${(e.corrections || []).length ? `<div class="misread"><b>本轮更正：</b>${esc(e.corrections[e.corrections.length - 1].summary || e.corrections[e.corrections.length - 1].after)}</div>` : ''}
      <div class="meta">${statusPill(e.policy_status)}${evPill(e.evidence)}${proofBtns(ch)}<a class="btn" href="${hashFor(e.id)}">分析与全部来源</a></div>
      <div class="small muted">候选 ${L.considered} 条已核实变化（${esc(L.from)}–${esc(L.to)}）；规则：官方/企业原文已核对、旧基线已核实、时刻可证明、有原文定位。</div></section>`;
  }

  // ---------- home ----------
  function scopeHTML() {
    const wr = (D.watch || {}).last_run;
    if (state.mode !== 'live' || !wr) return '<span>固定快照：见页脚的研究覆盖说明。</span>';
    return `<span>本次实际检查（运行 ${esc(wr.run_id)}，窗口 ${esc(fmtET(wr.window.from))} → ${esc(fmtET(wr.window.to))} ET）：</span>
      <ul class="scope">${wr.sources.map((x) => `<li><span class="mono">${esc({ unchanged: '未变', unchanged_text: '文本未变', changed_no_new_rows: '无新行', new_items: '有新项', changed: '有变化', baseline: '基线', failed: '失败', changed_unparsed: '无法解析' }[x.status] || x.status)}</span> ${esc(x.label || x.id)}<span class="muted">：${esc(x.detail)}</span></li>`).join('')}</ul>`;
  }
  function renderHome() {
    const a = asOf();
    const live = state.mode === 'live';
    const today = C.todayView(EVENTS, a);
    const week = C.weekView(EVENTS, a);
    const prep = C.prepView(EVENTS, a, 90);
    const unc = C.uncertaintyView(EVENTS, a, 3);
    const prev = D.previous_edition;
    const since = live ? C.sinceLastView(EVENTS, prev && prev.started_at, ((D.watch || {}).last_run || {}).finished_at) : null;

    const todayBlock = today.confirmed.length
      ? `<ul class="list">${today.confirmed.map((x) => `<li class="item">${link(x.event)}<div class="meta">${clsPill(x.change.type)}<span class="small">${esc(x.change.summary)}</span></div></li>`).join('')}</ul>`
      : `<div class="empty"><b>${esc(a.date)} 当日经核实的新变化：0 条。</b>${scopeHTML()}
          ${today.pending.length ? `<span>待核实（发布时刻无法证明早于截止）：${today.pending.map((x) => link(x.event)).join('；')}</span>` : ''}</div>`;

    // Q2: since last brief (live) / 7-day window (snapshots)
    let q2;
    if (since) {
      const kinds = ['new', 'substantive', 'backfill', 'repeat', 'pending'];
      const cnt = kinds.map((k) => `<div class="count"><span class="n">${since.counts[k]}</span><span class="small">${esc(C.SINCE_TYPES[k])}</span></div>`).join('');
      const items = since.items.filter((x) => x.kind !== 'evidence' || true).slice(0, 12).map((x) => `<li class="item"><div class="meta">${pill('p-' + ({ backfill: 'evidence', substantive: 'substantive', new: 'new', repeat: 'repeat', pending: 'pending', evidence: 'evidence' }[x.kind]), C.SINCE_TYPES[x.kind])}<span class="small mono">真实日期 ${esc(x.date)}</span>${x.change ? `<span class="small muted">收录 ${esc(fmtET(x.change.recorded_at))}</span>` : ''}</div>${link(x.event)}
        <div class="small">${esc(x.change ? x.change.summary : x.revision.note)}</div></li>`).join('');
      q2 = `<section class="panel" aria-labelledby="h-week"><header><span class="q">判断 2</span><h2 id="h-week">自上次晨报后，多知道了什么？</h2>
          <span class="small muted mono">上一期 ${esc(prev ? fmtET(prev.started_at) : '—')} → 本期 ${esc(fmtET(a.cutoffISO))} ET</span></header>
        <div class="counts c5">${cnt}</div>
        <div class="small muted">按主事件计数；每条保留真实发生日。周一早晨这一栏覆盖周五截止后到周一截止前，周末发生的变化按其真实日期列出。</div>
        <ul class="list">${items || `<li class="empty"><b>自上一期以来没有新增或修订。</b>${scopeHTML()}</li>`}</ul>
        <details><summary class="small">近 7 天（${esc(week.from)} → ${esc(week.to)}）按事件日统计</summary><div class="small">新进展 ${week.counts.new} · 实质更新 ${week.counts.substantive} · 待核实 ${week.counts.pending} · 仅重复 ${week.counts.repeat}；重复报道 ${week.reportCount} 篇已并入主事件。</div>
          <ul class="list">${week.groups.map((g) => `<li class="item">${link(g.event)}<div class="meta">${clsPill(g.cls)}</div></li>`).join('')}</ul></details>
      </section>`;
    } else {
      const counts = ['new', 'substantive', 'repeat', 'pending'].map((k) => `<div class="count"><span class="n">${week.counts[k]}</span><span class="small">${esc(C.CHANGE_TYPES[k].label)}</span></div>`).join('');
      q2 = `<section class="panel" aria-labelledby="h-week"><header><span class="q">判断 2</span><h2 id="h-week">快照前 7 天改变了什么？</h2><span class="small muted mono">${esc(week.from)} → ${esc(week.to)}</span></header>
        <div class="counts">${counts}</div><div class="small muted">按主事件计数：${week.eventCount} 个事件；${week.reportCount} 篇重复报道已并入。</div>
        <ul class="list">${week.groups.map((g) => { const m = g.changes.find((c) => c.type === g.cls) || g.changes[0]; return `<li class="item">${link(g.event)}<div class="meta">${clsPill(g.cls)}${statusPill(g.event.policy_status)}</div>${m.from || m.to ? `<dl class="delta"><dt>此前</dt><dd>${esc(m.from || '—')}</dd><dt>现在</dt><dd>${esc(m.to || m.summary)}</dd></dl>` : `<span class="small">${esc(m.summary)}</span>`}</li>`; }).join('') || '<li class="empty">窗口内无变化记录。</li>'}</ul></section>`;
    }

    const prow = (r) => `<li class="item"><div class="meta"><span class="mono">${esc(r.date.date)}</span>${r.precision !== 'day' ? pill('p-month', r.precision === 'month' ? '仅精确到月' : '仅精确到年') : r.today ? pill('p-today', '今天') : `<span class="small muted">${r.daysAway} 天后</span>`}${pill('p-evidence', C.DATE_KINDS[r.date.kind])}${r.date.estimated ? pill('p-pending', '预计') : ''}${statusPill(r.date.status || r.event.policy_status)}</div>
      ${link(r.event)}<div class="prep"><span class="k">谁</span> ${esc(r.prep.who)}　<span class="k">准备什么</span> ${esc(r.prep.what)}　<span class="k">何时前</span> ${esc(r.prep.by)}${r.prep.derived ? ' <span class="muted small">（按影响对象自动推出）</span>' : ''}</div></li>`;
    const q3 = `<section class="panel" aria-labelledby="h-up"><header><span class="q">判断 3</span><h2 id="h-up">接下来要准备什么？</h2><span class="small muted mono">${esc(prep.from)} → ${esc(prep.to)}</span></header>
      <h3 class="sub3">今天生效（已定案）</h3><ul class="list">${prep.today.map(prow).join('') || '<li class="small muted">今天没有已定案事项生效。</li>'}</ul>
      <h3 class="sub3">未来 90 天已定案</h3><ul class="list">${prep.final90.map(prow).join('') || '<li class="small muted">无。</li>'}</ul>
      <details${prep.tentative.length <= 4 ? ' open' : ''}><summary class="sub3">提案 / 预计 / 待批准 / 仅精确到月（${prep.tentative.length}，按原精度）</summary><ul class="list">${prep.tentative.map(prow).join('')}</ul></details></section>`;

    const uncs = unc.map((u) => { const x = u.event.uncertainty; return `<li class="item">${link(u.event)}<div class="meta">${evPill(u.event.evidence)}<span class="score">优先分 ${u.score}</span></div>
      <div class="unc"><span><span class="k">缺哪份证据</span> ${esc(x.missing)}</span><span><span class="k">影响哪项商业判断</span> ${esc(x.decision_at_risk)}</span>
      <span><span class="k">下一步查</span> ${esc(x.next_doc.agency)}：${esc(x.next_doc.document)}</span><span><span class="k">已知</span> ${esc(x.known)}</span>${x.conflict ? `<span><span class="k">来源冲突</span> ${esc(x.conflict.a)} ⇄ ${esc(x.conflict.b)}；争议点：${esc(x.conflict.point)}</span>` : ''}</div></li>`; }).join('');

    $('#main').innerHTML = `
      ${leadHTML(a)}
      <div class="grid4">
        <section class="panel" aria-labelledby="h-first"><header><span class="q">判断 1</span><h2 id="h-first">${esc(a.date)} 当日核实了什么？</h2></header>${todayBlock}</section>
        ${q2}${q3}
        <section class="panel" aria-labelledby="h-unc"><header><span class="q">判断 4</span><h2 id="h-unc">哪件事还不能下结论？</h2></header>
          <ul class="list">${uncs}</ul><div class="note">排序：商业影响×2 + 证据缺口×1.5 + 时间紧迫性 + 来源冲突。</div></section>
      </div>
      ${usageHTML()}
      ${renderExplorerShell()}`;
    bindExplorer();
    renderResults();
  }
  function usageHTML() {
    const U = D.usage; if (!U) return '';
    return `<section class="panel usage" aria-labelledby="h-usage"><details><summary><h2 id="h-usage" style="display:inline">本次运行用量</h2></summary>
      <div class="tbl"><table><thead><tr><th>阶段</th><th>模型</th><th>强度</th><th>调用</th><th>输入 token</th><th>输出 token</th><th>统计范围</th></tr></thead><tbody>
      ${U.rows.map((r) => `<tr><td>${esc(r.stage)}</td><td>${esc(r.model)}</td><td>${esc(r.effort)}</td><td class="mono">${esc(r.calls)}</td><td class="mono">${esc(r.input_tokens)}</td><td class="mono">${esc(r.output_tokens)}</td><td class="small">${esc(r.scope)}</td></tr>`).join('')}
      </tbody></table></div><p class="small muted">${esc(U.note || '')}</p></details></section>`;
  }

  // ---------- explorer ----------
  const FACETS = [['topic', 'topics', '主题'], ['audience', 'audiences', '影响对象'], ['company', 'companies', '公司'], ['product', 'products', '产品'], ['payer', 'payers', 'Payer/计划']];
  function opt(v, label, cur) { return `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label)}</option>`; }
  function renderExplorerShell() {
    const f = state.filter;
    const facetSel = FACETS.map(([k, key, lab]) => `<label class="f" for="f-${k}">${lab}<select id="f-${k}" data-k="${k}">${opt('', '全部', f[k])}${C.facetValues(EVENTS, key).map(([v, n]) => opt(v, `${v}（${n}）`, f[k])).join('')}</select></label>`).join('');
    return `<section class="explore" id="explore" aria-labelledby="h-exp">
      <h2 id="h-exp">查找与核验</h2>
      <form class="filters" id="filters" role="search">
        <label class="f" for="f-q">关键词（标题、摘要、主张、公司、产品、来源名）<input class="search" id="f-q" data-k="q" type="search" value="${esc(f.q)}" placeholder="例如：Zepbound、340B、ASP、Trulicity、DistilINFO"></label>
        <div class="frow">
          <label class="f" for="f-cls">近 7 天进展分类<select id="f-cls" data-k="cls">${opt('', '全部', f.cls)}${['new', 'substantive', 'pending', 'repeat', 'evidence'].map((k) => opt(k, C.CHANGE_TYPES[k].label, f.cls)).join('')}${opt('none', '近 7 天无变化', f.cls)}</select></label>
          <label class="f" for="f-evidence">证据强度<select id="f-evidence" data-k="evidence">${opt('', '全部', f.evidence)}${Object.entries(C.EVIDENCE).map(([k, v]) => opt(k, `${k}｜${v}`, f.evidence)).join('')}</select></label>
          <label class="f" for="f-status">政策状态<select id="f-status" data-k="status">${opt('', '全部', f.status)}${Object.entries(C.STATUS).map(([k, v]) => opt(k, v, f.status)).join('')}</select></label>
          ${facetSel}
          <label class="f" for="f-dateFrom">日期起<input id="f-dateFrom" data-k="dateFrom" type="date" value="${esc(f.dateFrom)}"></label>
          <label class="f" for="f-dateTo">日期止<input id="f-dateTo" data-k="dateTo" type="date" value="${esc(f.dateTo)}"></label>
          <label class="f" for="f-sort">排序<select id="f-sort" data-k="sort">${opt('priority', '优先分', f.sort)}${opt('recent', '事件日（新→旧）', f.sort)}${opt('upcoming', '最近的生效/截止日', f.sort)}</select></label>
        </div>
      </form>
      <div class="status-line" id="status-line" aria-live="polite"></div>
      <div class="results" id="results"></div>
    </section>`;
  }
  function bindExplorer() {
    const form = $('#filters');
    form.addEventListener('submit', (ev) => ev.preventDefault());
    form.addEventListener('input', (ev) => { const k = ev.target.dataset.k; if (!k) return; state.filter[k] = ev.target.value; store.set('filter', state.filter); renderResults(); });
  }
  function activeConds() {
    const f = state.filter, out = [];
    const lab = { q: '关键词', cls: '进展', evidence: '证据', status: '状态', topic: '主题', audience: '影响对象', company: '公司', product: '产品', payer: 'Payer', dateFrom: '日期起', dateTo: '日期止' };
    for (const k of Object.keys(lab)) if (f[k]) {
      let v = f[k];
      if (k === 'cls') v = v === 'none' ? '近 7 天无变化' : C.CHANGE_TYPES[v].label;
      if (k === 'status') v = C.STATUS[v]; if (k === 'evidence') v = `${v}｜${C.EVIDENCE[v]}`;
      out.push(`${lab[k]}：${v}`);
    }
    return out;
  }
  function renderResults() {
    const a = asOf();
    const res = C.applyFilters(EVENTS, state.filter, a);
    const conds = activeConds();
    $('#status-line').innerHTML = `<b id="match-count">匹配 ${res.length} / ${EVENTS.length} 个事件</b>
      <span class="muted">${conds.length ? '当前条件：' + esc(conds.join('；')) : '未设置筛选条件'}</span>
      ${conds.length ? '<button type="button" class="btn" id="clear-filters">清除全部条件</button>' : ''}
      <span class="small muted" style="flex-basis:100%">${esc(C.SORT_REASON[state.filter.sort] || C.SORT_REASON.priority)}</span>`;
    const cb = $('#clear-filters'); if (cb) cb.onclick = clearFilters;
    $('#results').innerHTML = res.length ? res.map((e) => cardHTML(e, a)).join('') :
      `<div class="empty" id="zero-state"><b>没有事件同时满足这些条件。</b><span>可以放宽一个条件，或</span><button type="button" class="btn" id="clear-filters-2">清除全部条件</button></div>`;
    const cb2 = $('#clear-filters-2'); if (cb2) cb2.onclick = clearFilters;
    $('#results').querySelectorAll('input[type=checkbox]').forEach((el) => el.addEventListener('change', () => toggleSel(el.value, el.checked)));
  }
  function cardHTML(e, a) {
    const w = C.weekClass(e, a), nf = C.nearestForward(e, a);
    return `<article class="card"><input type="checkbox" id="sel-${e.id}" value="${e.id}" ${state.selected.has(e.id) ? 'checked' : ''} aria-label="加入简报：${esc(e.title)}">
      <div class="body"><span class="id">${e.id}</span>${link(e)}
      <div class="meta">${clsPill(w)}${statusPill(e.policy_status)}${evPill(e.evidence)}<span class="small muted">事件日 ${dateTag(e.event_date.date)}</span>${nf ? `<span class="small muted">· ${esc(C.DATE_KINDS[nf.d.kind])} ${esc(nf.d.date)}</span>` : ''}</div>
      <div class="small">${esc(e.summary)}</div>
      <div class="small muted">${esc((e.topics || []).join(' · '))}${e.payers && e.payers.length ? ' ｜ ' + esc(e.payers.join('、')) : ''}</div></div></article>`;
  }
  function clearFilters() { state.filter = Object.assign({}, C.EMPTY_FILTER); store.set('filter', state.filter); renderHome(); $('#f-q').focus(); }
  function toggleSel(id, on) { on ? state.selected.add(id) : state.selected.delete(id); store.set('selected', [...state.selected]); renderTray(); }

  // ---------- detail ----------
  function renderDetail(id) {
    const e = byId[id];
    if (!e) { $('#main').innerHTML = `<div class="empty">找不到事件 ${esc(id)}。<a href="#">返回首页</a></div>`; return; }
    const a = asOf(), an = e.analysis || {};
    const step = (lab, txt, tag) => `<div><span class="lab">${lab}</span><div>${esc(txt || '—')} ${tag || ''}</div></div>`;
    const claims = e.claims.map((c) => `<tr id="${c.id}"><td><span class="pill k-${c.kind}">${{ fact: '事实', inference: '推断', open: '未解决' }[c.kind]}</span></td><td>${esc(c.text)}<div class="small muted">定位：${esc(c.locator || '—')}</div></td><td>${c.source_ids.map((sid) => srcRef(sid, true)).join('')}</td></tr>`).join('');
    const kds = e.key_dates.map((d) => `<tr><td class="mono">${esc(d.date)}</td><td>${esc(C.DATE_KINDS[d.kind] || d.kind)}${C.precisionOf(d.date) !== 'day' ? ' ' + pill('p-month', '非日精度') : ''}${d.estimated ? ' ' + pill('p-pending', '预计') : ''}</td><td>${d.status ? statusPill(d.status) : ''}</td><td>${esc(d.label)}</td></tr>`).join('');
    const chs = e.changes.map((c) => `<tr><td class="mono">${esc(c.date)}</td><td>${clsPill(c.type)}${c.time_unverified ? ' ' + pill('p-pending', '时刻未证实') : ''}${c.published_at && c.published_at > (D.snapshot.cutoffISO) ? ' ' + pill('p-pending', '晚于研究截止，未计入') : ''}</td><td>${esc(c.summary)}${c.from || c.to ? `<div class="small muted">此前：${esc(c.from || '—')} → 现在：${esc(c.to || '—')}</div>` : ''}<div class="small muted">${c.changes_judgment ? '改变判断' : '不改变判断'}｜录入 ${esc((c.recorded_at || '').slice(0, 16))}Z</div></td><td>${c.source_ids.map(srcRef).join('')}</td></tr>`).join('');
    const revs = e.revisions.map((r) => `<tr><td class="mono">r${r.rev}</td><td class="mono">${esc(r.at.slice(0, 16))}Z</td><td>${esc(r.note)}</td><td class="small">${esc(r.fields.join(', '))}</td><td class="id">${esc(r.batch_id)}</td></tr>`).join('');
    const x = e.uncertainty;
    $('#main').innerHTML = `<article class="detail" aria-labelledby="d-title">
      <div><a class="btn back" href="#" id="back">← 返回列表（保留筛选）</a></div>
      <header style="display:grid;gap:6px"><span class="id">${e.id}｜主事件 ID</span><h2 id="d-title">${esc(e.title)}</h2>
        <div class="meta">${clsPill(C.weekClass(e, a))}${statusPill(e.policy_status)}${evPill(e.evidence)}<span class="small muted">影响 ${e.impact}/5 · 事件日 ${dateTag(e.event_date.date)}</span></div>
        <p style="margin:0;max-width:70ch">${esc(e.summary)}</p>
        <div class="meta"><button type="button" class="btn ${state.selected.has(e.id) ? '' : 'primary'}" id="add-brief">${state.selected.has(e.id) ? '已加入简报（点此移除）' : '加入简报'}</button></div></header>
      ${(() => { const ch = C.mainChange(e); return ch && ch.proof ? `<section class="panel"><h3>本次变化与原文</h3><dl class="delta"><dt>旧条件</dt><dd>${esc(ch.from || '—')}</dd><dt>新条件</dt><dd>${esc(ch.to || ch.summary)}</dd></dl><div class="small">${esc(C.dateLines(e, ch))}</div><div class="small muted">原文定位：${esc(ch.proof.locator || '')}${ch.prior_proof ? `｜旧版：${esc(ch.prior_proof.locator || '')}` : ''}</div><div class="meta">${proofBtns(ch)}</div></section>` : ''; })()}
      ${e.misread ? `<div class="misread"><b>最容易误读：</b>${esc(e.misread)}</div>` : ''}
      ${(e.corrections || []).length ? `<section class="panel"><h3>判断更正记录</h3><div class="tbl"><table><thead><tr><th>轮次</th><th>原判断</th><th>新判断</th><th>原因与新证据</th></tr></thead><tbody>${e.corrections.map((c) => `<tr><td>${esc(c.round)}</td><td>${esc(c.before)}</td><td>${esc(c.after)}</td><td>${esc(c.reason)}${(c.evidence || []).map((u) => `<div class="small"><a href="${esc(u.url)}" target="_blank" rel="noopener">${esc(u.label)}</a></div>`).join('')}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
      <section class="panel"><h3>分析链</h3><div class="chain">
        ${step('原始事实', an.fact)}${step('此前状态', an.prior, an.baseline_verified === false ? pill('p-pending', '旧基线未能独立核实') : '')}${step('本次差异', an.delta)}${step('影响对象与机制', an.mechanism)}${step('商业含义', an.implication, pill('p-substantive', '推断'))}${step('建议核查', an.next_check)}</div></section>
      <section class="panel"><h3>主张与原文定位</h3><div class="tbl"><table><thead><tr><th>类型</th><th>主张</th><th>来源与定位</th></tr></thead><tbody>${claims}</tbody></table></div></section>
      <section class="panel"><h3>关键日期</h3><div class="tbl"><table><thead><tr><th>日期</th><th>类型</th><th>状态</th><th>说明</th></tr></thead><tbody>${kds || '<tr><td colspan="4">无</td></tr>'}</tbody></table></div></section>
      ${x ? `<section class="panel"><h3>不确定性</h3><div class="unc"><span><span class="k">已知</span> ${esc(x.known)}</span><span><span class="k">缺的证据</span> ${esc(x.missing)}</span><span><span class="k">受影响决策</span> ${esc(x.decision_at_risk)}</span><span><span class="k">下一步查</span> ${esc(x.next_doc.agency)}：${esc(x.next_doc.document)}</span>${x.conflict ? `<span><span class="k">来源冲突</span> A：${esc(x.conflict.a)}｜B：${esc(x.conflict.b)}｜争议点：${esc(x.conflict.point)}</span>` : ''}</div></section>` : ''}
      <section class="panel"><h3>变化记录（含重复报道与新证据）</h3><div class="tbl"><table><thead><tr><th>变化日</th><th>分类</th><th>内容</th><th>来源</th></tr></thead><tbody>${chs || '<tr><td colspan="4">无变化记录（背景事件）</td></tr>'}</tbody></table></div></section>
      <section class="panel"><h3>修订历史</h3><div class="tbl"><table><thead><tr><th>版本</th><th>时间</th><th>说明</th><th>变更字段</th><th>批次</th></tr></thead><tbody>${revs}</tbody></table></div></section>
    </article>`;
    $('#back').onclick = (ev) => { ev.preventDefault(); goHome(); };
    $('#add-brief').onclick = () => { toggleSel(e.id, !state.selected.has(e.id)); renderDetail(id); };
    $('#d-title').setAttribute('tabindex', '-1'); $('#d-title').focus();
  }
  function goHome() {
    if (history.length > 1 && state.cameFromHome) history.back();
    else location.hash = '';
  }

  // ---------- brief ----------
  function renderTray() {
    const n = state.selected.size, t = $('#tray');
    t.hidden = n === 0 || location.hash === '#brief';
    t.innerHTML = `<div class="wrap"><span>已选 <b class="mono">${n}</b> 个事件</span><span style="display:flex;gap:8px"><button type="button" class="btn" id="tray-clear">清空</button><a class="btn primary" href="#brief" id="tray-go">生成简报 / 案例笔记</a></span></div>`;
    $('#tray-clear').onclick = () => { state.selected.clear(); store.set('selected', []); render(); };
  }
  function renderBrief() {
    const sel = [...state.selected].map((id) => byId[id]).filter(Boolean);
    const text = sel.length ? C.makeBrief(sel, SRC, asOf(), state.briefMode === 'case' ? 'case' : 'exec') : '';
    $('#main').innerHTML = `<section class="detail" aria-labelledby="b-title"><div><a class="btn back" href="#" id="back">← 返回列表（保留筛选）</a></div>
      <h2 id="b-title">简报生成</h2>
      <span class="seg" role="group" aria-label="格式"><button type="button" id="bm-exec" aria-pressed="${state.briefMode !== 'case'}">主管简报</button><button type="button" id="bm-case" aria-pressed="${state.briefMode === 'case'}">MBA 案例笔记</button></span>
      ${sel.length ? `<p class="small muted">包含 ${sel.length} 个事件：${sel.map((e) => esc(e.title)).join('；')}。每条带来源、日期、证据等级与不确定性；“推断”已标注。</p>
      <label class="f" for="brief-out">可复制文本<textarea class="out" id="brief-out" readonly>${esc(text)}</textarea></label>
      <div class="meta"><button type="button" class="btn primary" id="copy">复制全文</button><span id="copy-msg" class="small muted" aria-live="polite"></span></div>`
      : '<div class="empty">还没有选中事件。在列表中勾选事件，或在详情页点击“加入简报”。</div>'}</section>`;
    $('#back').onclick = (ev) => { ev.preventDefault(); location.hash = ''; };
    $('#bm-exec').onclick = () => { state.briefMode = 'exec'; renderBrief(); };
    $('#bm-case').onclick = () => { state.briefMode = 'case'; renderBrief(); };
    const cp = $('#copy');
    if (cp) cp.onclick = () => {
      const ta = $('#brief-out');
      const done = (m) => { $('#copy-msg').textContent = m; };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(ta.value).then(() => done('已复制。'), () => { ta.select(); done('浏览器不允许直接复制，已选中全文，请按 Ctrl/⌘+C。'); });
      else { ta.select(); done('已选中全文，请按 Ctrl/⌘+C。'); }
    };
    $('#b-title').setAttribute('tabindex', '-1'); $('#b-title').focus();
  }

  function renderFoot() {
    $('#foot').innerHTML = `<span>R02 固定快照 ${esc(D.snapshot.label)}；R01 固定快照 ${esc(D.r01_snapshot.label)}（America/New_York）。仅纳入能证明在截止前公开的信息；“推断”为分析判断。</span>
      <span>数据 ${EVENTS.length} 个主事件 · ${Object.keys(SRC).length} 个来源 · 生成于 <span class="mono">${esc(D.generated_at.slice(0, 16))}Z</span>。</span>`;
  }

  // ---------- router ----------
  let lastView = 'home';
  function render() {
    setData(); renderTop(); renderFoot();
    const h = location.hash;
    const id = idFromHash(h);
    if (id) { if (lastView === 'home') state.lastListScroll = window.scrollY; state.cameFromHome = lastView === 'home'; renderDetail(id); window.scrollTo(0, 0); lastView = 'detail'; }
    else if (h === '#brief') { renderBrief(); window.scrollTo(0, 0); lastView = 'brief'; }
    else { renderHome(); if (lastView !== 'home') { window.scrollTo(0, state.lastListScroll || 0); } lastView = 'home'; }
    renderTray();
  }
  window.addEventListener('hashchange', render);
  render();
  window.__AD = { state, render, asOf }; // test hook
})();
