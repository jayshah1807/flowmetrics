import fs from 'node:fs';
import { j } from './jira.mjs';
async function all(jql, fields) {
  const out = []; let token;
  do { const r = await j('POST', '/rest/api/3/search/jql', { jql, fields, maxResults: 100, ...(token ? { nextPageToken: token } : {}) }); out.push(...r.issues); token = r.nextPageToken; } while (token);
  return out;
}
const truth = {};
for (const p of ['FM', 'KAN', 'SAM1']) {
  const is = await all(`project = ${p}`, ['status', 'issuetype', 'customfield_10036', 'customfield_10016', 'customfield_10020', 'assignee', 'customfield_10021']);
  const byCat = {}, byType = {};
  for (const i of is) { const c = i.fields.status.statusCategory.key; byCat[c] = (byCat[c] || 0) + 1; byType[i.fields.issuetype.name] = (byType[i.fields.issuetype.name] || 0) + 1; }
  const sp36 = is.reduce((a, i) => a + (i.fields.customfield_10036 ?? 0), 0), sp16 = is.reduce((a, i) => a + (i.fields.customfield_10016 ?? 0), 0);
  const estimated = is.filter((i) => i.fields.customfield_10036 != null || i.fields.customfield_10016 != null).length;
  truth[p] = { total: is.length, byCat, byType, sp_customfield_10036: sp36, sp_customfield_10016: sp16, estimated, unassigned: is.filter((i) => !i.fields.assignee).length, flagged: is.filter((i) => i.fields.customfield_10021?.length).length };
}
const sprints = (await j('GET', '/rest/agile/1.0/board/3/sprint?maxResults=50')).values;
truth.sprints = [];
for (const s of sprints) {
  const is = (await j('GET', `/rest/agile/1.0/sprint/${s.id}/issue?maxResults=100&fields=status,customfield_10036`)).issues;
  truth.sprints.push({ id: s.id, name: s.name, state: s.state, issues: is.length, done: is.filter((i) => i.fields.status.statusCategory.key === 'done').length, points: is.reduce((a, i) => a + (i.fields.customfield_10036 ?? 0), 0) });
}
fs.writeFileSync('truth.json', JSON.stringify(truth, null, 1));
console.log(JSON.stringify(truth, null, 1));
