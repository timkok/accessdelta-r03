# AccessDelta — 源码说明（R03）

美国制药准入、定价与报销晨报。无第三方依赖：Node ≥ 18（测试用 v25）+ Python 3（仅用于本地静态服务）+ `pdftotext`（poppler，监测 PDF 时需要）。

## 目录

| 路径 | 作用 |
|---|---|
| `research/batch-*.json` | 人工研究批次（001–002 R01，003 R02，004 R03 核验与更正） |
| `lib/core.js` | 纯函数逻辑：美东日期、今日/7 天/自上次晨报、已核实头条、准备时间线、不确定性、筛选、简报。Node 与浏览器共用 |
| `pipeline/ingest.js` | 批次 → `../data/store.json`：稳定 ID、批次幂等、记录级校验、修订历史（含 `kind: substantive`） |
| `pipeline/watch.js` | 每日规则监测（0 模型 token）：从最近完整核查截止接着查；失败来源记入 `open_gaps`；`--only-gaps` 只补缺口 |
| `pipeline/build.js` | store → `../data/*.json|csv`、`../data/view-latest.json`、单文件站点 `../docs/index.html`；R01/R02 快照只读 |
| `site/template.html`, `site/app.js` | 页面模板与前端 |
| `tests/run-tests.js` | 57 项验收检查 |

## 启动（从干净目录解压 source.zip 后）

```bash
cd source
npm test            # 57 项检查（无 data/ 时在内存中由研究批次重建）
npm run update      # ingest + build → ../data 与 ../docs/index.html
npm run serve       # http://127.0.0.1:4402 （服务 ../docs）
```

## 每日更新

```bash
cd source
node pipeline/watch.js --trigger manual   # 规则监测，写 data/watch-runs/*.json
node pipeline/build.js && node tests/run-tests.js
node pipeline/watch.js --only-gaps        # 上一轮有失败来源时，只补缺口
```

云端：`.github/workflows/update.yml`（手动触发）。工作日日程配置在 `../deploy/morning-schedule.yml`，**未放进 `.github/workflows/`，因此没有启用**；启用方法见 `../START_HERE.md`。

## 关键规则

- **今日**只看真实变化日（`changes[].date`），不看录入时间 `recorded_at`；补录单独计数。
- 截止时点之后发布（`published_at` > cutoff）的变化不计入快照；当日但发布时刻无法证明早于截止的条目（`time_unverified`）进入“待核实”。
- 7 天窗口 = 截止日往前 6 天至截止日（美东日历日，含两端）；只有日期范围完全落在窗口内的变化才计数，月/年精度的日期单列。
- 重复报道是主事件下 `type: "repeat"` 的变化记录，按主事件只计一次。
- 日期保留原精度：`YYYY-MM-DD` / `YYYY-MM` / `YYYY`。

## 排除项

快照与源码不含任何凭据、令牌或本机缓存。
