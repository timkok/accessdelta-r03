// Fetch the public page and summarise its embedded data (events payload hash, counts, revisions, run id).
'use strict';
const crypto = require('crypto');
(async () => {
  const url = process.argv[2] || 'https://timkok.github.io/accessdelta-r03/';
  const html = await (await fetch(url + '?cb=' + Date.now(), { cache: 'no-store' })).text();
  const m = html.match(/window\.AD_DATA\s*=\s*(\{[\s\S]*?\});\s*<\/script>/) || html.match(/AD_DATA\s*=\s*(\{[\s\S]*?\})\s*;?\s*\n/);
  const D = JSON.parse(m[1]);
  const ev = D.events;
  console.log(JSON.stringify({ fetched_at: new Date().toISOString(), url, generated_at: D.generated_at, run_id: D.watch && D.watch.last_run && D.watch.last_run.run_id,
    events: ev.length, revisions: ev.reduce((n, e) => n + e.revisions.length, 0), changes: ev.reduce((n, e) => n + e.changes.length, 0), claims: ev.reduce((n, e) => n + e.claims.length, 0),
    events_payload_sha: crypto.createHash('sha256').update(JSON.stringify(ev)).digest('hex').slice(0, 16) }, null, 2));
})();
