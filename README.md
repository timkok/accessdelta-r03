# AccessDelta — US pharma market access change desk (R03)

Public read-only site: GitHub Pages serves `docs/index.html`. Visitors browse, search, filter and copy briefs entirely in the browser (0 model tokens).

- `source/` — code (see `source/README.md`); `source/pipeline/watch.js` is the rule-based daily watcher.
- `data/` — canonical store, exports, R01 frozen snapshot (`data/r01-snapshot/`), R02 frozen snapshot (`data/r02-snapshot/`), usage table (`data/usage.json`), watch state, watch run logs.
- `.github/workflows/update.yml` — manual / called update run. `deploy/morning-schedule.yml` — weekday 10:00 UTC schedule config, **not installed** (copy into `.github/workflows/` to enable).

Research and analysis are informational, built from public sources with dates and locators; items marked 推断 are analysis, not source text.
