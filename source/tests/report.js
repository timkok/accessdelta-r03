#!/usr/bin/env node
/* Builds qa/TEST_REPORT.md from qa/test-results.json (automated) and qa/ui-and-access-test-log.json (browser/access). */
'use strict';
const fs = require('fs');
const path = require('path');
const QA = path.join(__dirname, '..', '..', 'qa');
const auto = JSON.parse(fs.readFileSync(path.join(QA, 'test-results.json'), 'utf8'));
const ui = JSON.parse(fs.readFileSync(path.join(QA, 'ui-and-access-test-log.json'), 'utf8'));
const cell = (v) => (typeof v === 'string' ? v : JSON.stringify(v)).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const GROUPS = { 1: '① 历史补录与今日', 2: '② 美东日期、七天边界、重复报道', 3: '③ 定案/提案/当日生效/月份精度/价格年度', 4: '④ 组合筛选（逻辑层）', 5: '⑤ 真实事件全链路', 6: '⑥ 重复导入、部分失败与重试' };

let md = `# AccessDelta R01 测试报告\n\n`;
md += `- 自动化：\`node source/tests/run-tests.js\`，运行于 ${auto.summary.ran_at}（Node ${auto.summary.node}）。结果 **${auto.summary.pass}/${auto.summary.total} 通过**。\n`;
md += `- 首次运行 45/46：4g 期望值漏掉了仅知年份（2026）的 CVS/Dexcom 事件；按设计“日期区间与非日精度日期重叠即命中”，修正期望后通过。原始失败记录：\`qa/test-results-run1-with-1-fail.json\`。\n`;
md += `- 测试数据：①–③、⑥ 使用 \`source/tests/fixtures/\` 合成夹具（标题带“[测试夹具]”），不写入 \`data/store.json\`；④⑤ 读取正式研究数据但只读。\n`;
md += `- 浏览器与权限测试：${ui.environment}；${ui.executed_at_utc}。截图在 \`qa/screens/\`，只作辅助。\n\n`;

for (const g of Object.keys(GROUPS)) {
  md += `## ${GROUPS[g]}\n\n| ID | 检查 | 测试输入 | 预期 | 实际 | 状态 |\n|---|---|---|---|---|---|\n`;
  for (const r of auto.results.filter((x) => x.id.startsWith(g))) md += `| ${r.id} | ${cell(r.name)} | ${cell(r.input)} | ${cell(r.expected)} | ${cell(r.actual)} | ${r.status} |\n`;
  if (g === '4') {
    md += `\n**④ 界面路径（键盘与手机宽度各走通一次）**\n\n| ID | 检查 | 测试输入 | 预期 | 实际 | 状态 |\n|---|---|---|---|---|---|\n`;
    for (const r of ui.results.filter((x) => x.id.startsWith('4-UI'))) md += `| ${r.id} | ${cell(r.name)} | ${cell(r.input)} | ${cell(r.expected)} | ${cell(r.actual)} | ${r.status} |\n`;
  }
  if (g === '5') {
    md += `\n**⑤ 最容易误读的一点**：IPAY 2028 事实表中 Trulicity “−84%”是相对 2025 年 Medicare **毛成本**（gross cost）的降幅，不是相对净价；CMS 自己给出的净节省口径是 45%（计入 Manufacturer Discount Program 后 33%）。另外，该事件在 7 天视图里只以“仅重复报道 + 新增证据”出现，因为 CMS 公布日 11-23 早于窗口起点 11-25——这是正确结果，不是遗漏。\n`;
  }
  md += '\n';
}
md += `## ⑦ 部署权限\n\n| ID | 检查 | 测试输入 | 预期 | 实际 | 状态 |\n|---|---|---|---|---|---|\n`;
for (const r of ui.results.filter((x) => x.id.startsWith('7'))) md += `| ${r.id} | ${cell(r.name)} | ${cell(r.input)} | ${cell(r.expected)} | ${cell(r.actual)} | ${r.status} |\n`;
md += `\n## 未验证或部分验证\n\n`;
md += `- 未用第二个已登录的 claude.ai 账号尝试打开（需他人账号或改动共享设置，均未执行）。匿名访问拿不到内容已验证；内容端点的 403 来自 Cloudflare 挑战页，因此它证明的是“未带凭据拿不到内容”，不单独证明应用层的账号授权判定。\n`;
md += `- “复制全文”在本次使用的内置浏览器中被 clipboard API 拒绝，已验证降级为全选；在普通桌面浏览器中直接复制未单独测试。\n`;
md += `- 持久化更新是半自动：新研究批次 → \`npm run update\` → 重新发布同一 Artifact。页面本身不在线抓取或写回数据。\n`;
md += `- 深色主题与 VoiceOver 读屏未做专项测试（CSS 已按 prefers-color-scheme 与 data-theme 提供深色令牌）。\n`;
fs.writeFileSync(path.join(QA, 'TEST_REPORT.md'), md);
console.log('wrote qa/TEST_REPORT.md');
