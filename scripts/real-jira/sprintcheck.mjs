import fs from 'node:fs';
import { j } from './jira.mjs';
const { tok, org } = JSON.parse(fs.readFileSync('session.json', 'utf8'));
const m = JSON.parse(fs.readFileSync('midsprint-result.json', 'utf8')), s = JSON.parse(fs.readFileSync('sprints-result.json', 'utf8'));
for (const id of [2, 3]) {
  const is = (await j('GET', `/rest/agile/1.0/sprint/${id}/issue?maxResults=100&fields=status,customfield_10036`)).issues;
  const pts = (f) => is.filter(f).reduce((a, i) => a + (i.fields.customfield_10036 ?? 0), 0);
  console.log(`Jira sprint ${id}: total ${pts(() => true)} pts, done ${pts((i) => i.fields.status.statusCategory.key === 'done')} pts, not done ${pts((i) => i.fields.status.statusCategory.key !== 'done')} pts`);
}
const one = async (k) => (await j('GET', `/rest/api/3/issue/${k}?fields=customfield_10036,summary`)).fields;
for (const k of [...m.addNow, m.removeNow]) console.log(k, 'points', (await one(k)).customfield_10036);
const B = `http://localhost:4000/api/v1/orgs/${org}`, h = { headers: { Authorization: `Bearer ${tok}` } };
const fm = (await (await fetch(`${B}/projects`, h)).json()).find((p) => p.key === 'FM');
const d = await (await fetch(`${B}/projects/${fm.id}/sprints/3`, h)).json();
console.log('Flowmetric sprint 2 tags:', d.issues.filter((i) => i.tag).map((i) => `${i.key}:${i.tag}`).join(' '));
const e = await (await fetch(`${B}/projects/${fm.id}/issues/${m.edited}`, h)).json();
console.log('edited summary in Flowmetric:', e.issue.summary);
