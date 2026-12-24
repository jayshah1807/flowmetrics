import fs from 'node:fs';
const { tok, org } = JSON.parse(fs.readFileSync('session.json', 'utf8'));
const truth = JSON.parse(fs.readFileSync('truth.json', 'utf8'));
const B = `http://localhost:4000/api/v1/orgs/${org}`;
const get = async (p) => { const r = await fetch(B + p, { headers: { Authorization: `Bearer ${tok}` } }); if (!r.ok) throw new Error(`${p} ${r.status} ${await r.text()}`); return r.json(); };
const projects = await get('/projects');
const rows = [];
const ok = (name, mine, theirs) => rows.push({ check: name, flowmetric: JSON.stringify(mine), jira: JSON.stringify(theirs), match: JSON.stringify(mine) === JSON.stringify(theirs) ? '✓' : '✗' });
for (const p of projects) {
  const t = truth[p.key]; if (!t) continue;
  let items = [], cursor = '';
  do { const r = await get(`/projects/${p.id}/issues?limit=100${cursor ? `&cursor=${cursor}` : ''}`); items.push(...r.items); cursor = r.nextCursor; } while (cursor);
  const byCat = {}; for (const i of items) byCat[i.status_category] = (byCat[i.status_category] || 0) + 1;
  const map = { todo: 'new', in_progress: 'indeterminate', done: 'done' };
  const mineCat = Object.fromEntries(Object.entries(byCat).map(([k, v]) => [map[k] ?? k, v]).sort());
  ok(`${p.key} issue count`, items.length, t.total);
  ok(`${p.key} by status category`, mineCat, Object.fromEntries(Object.entries(t.byCat).sort()));
  ok(`${p.key} story points total`, items.reduce((a, i) => a + (i.story_points ?? 0), 0), t.sp_customfield_10036 + t.sp_customfield_10016);
  ok(`${p.key} estimated issues`, items.filter((i) => i.story_points != null).length, t.estimated);
  ok(`${p.key} unassigned`, items.filter((i) => !i.assignee).length, t.unassigned);
  if (p.key === 'FM') {
    const sp = await get(`/projects/${p.id}/sprints`);
    console.log('Flowmetric sprints:', sp.sprints.map((s) => `${s.id}:${s.name}:${s.state}`).join(' | '));
    for (const ts of truth.sprints) {
      const mine = sp.sprints.find((s) => String(s.jira_id ?? s.jiraId ?? '') === String(ts.id) || (s.name === ts.name && s.state === ts.state));
      if (!mine) { ok(`sprint ${ts.name} (${ts.state}) present`, false, true); continue; }
      const d = await get(`/projects/${p.id}/sprints/${mine.id}`);
      ok(`sprint ${ts.name} (${ts.state}) issues`, d.issues.length, ts.issues);
      if (d.report) console.log(`  report ${ts.name}:`, JSON.stringify({ unit: d.report.unit, committed: d.report.committed, added: d.report.added, removed: d.report.removed, completed: d.report.completed, carriedOver: d.report.carriedOver, sayDo: d.report.sayDoPct, onTrack: d.report.onTrack }));
    }
    const ov = await get(`/projects/${p.id}/overview`);
    const bl = await get(`/projects/${p.id}/backlog`);
    console.log('  health', ov.health?.score ?? ov.overall?.score, 'backlog score', bl.score, 'byRule', bl.byRule.map((r) => `${r.id}:${r.count}`).join(' '));
    const fl = items.filter((i) => (i.problems || []).includes('flagged')).length; ok('FM flagged', fl, t.flagged);
  }
}
console.table(rows);
