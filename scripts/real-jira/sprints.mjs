import fs from 'node:fs';
import { j } from './jira.mjs';
const { items } = JSON.parse(fs.readFileSync('seed-result.json', 'utf8'));
const BOARD = 3;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const trIds = {};
async function move(key, to) {
  const t = await j('GET', `/rest/api/3/issue/${key}/transitions`);
  const tr = t.transitions.find((x) => x.to.name === to);
  if (!tr) throw new Error(`${key}: no transition to ${to} (${t.transitions.map((x) => x.to.name)})`);
  await j('POST', `/rest/api/3/issue/${key}/transitions`, { transition: { id: tr.id } });
}
const addTo = (sprintId, keys) => j('POST', `/rest/agile/1.0/sprint/${sprintId}/issue`, { issues: keys });
const iso = (d) => new Date(Date.now() + d * 864e5).toISOString();
const work = items.filter((i) => i.type !== 'Epic');
const s1keys = work.slice(0, 20).map((i) => i.key), s2keys = work.slice(20, 39).map((i) => i.key), late = work.slice(39, 42).map((i) => i.key), s3keys = work.slice(42, 52).map((i) => i.key);

// Sprint 1: plan, start, finish 14 of 20, close
const s1 = await j('POST', '/rest/agile/1.0/sprint', { name: 'FM Sprint 1', originBoardId: BOARD, goal: 'Ship login & billing basics' });
await addTo(s1.id, s1keys);
await j('POST', `/rest/agile/1.0/sprint/${s1.id}`, { state: 'active', startDate: iso(0), endDate: iso(0.02) });
for (const k of s1keys.slice(0, 14)) { await move(k, 'In Progress'); await move(k, 'Done'); }
for (const k of s1keys.slice(14, 17)) await move(k, 'In Progress');
await sleep(1500);
await j('POST', `/rest/agile/1.0/sprint/${s1.id}`, { state: 'closed' });
console.log('sprint 1 closed', s1.id);

// Sprint 2: carry over unfinished 6 + 19 new, start, then scope change
const s2 = await j('POST', '/rest/agile/1.0/sprint', { name: 'FM Sprint 2', originBoardId: BOARD, goal: 'Search and notifications' });
const carry = s1keys.slice(14);
await addTo(s2.id, [...carry, ...s2keys]);
await j('POST', `/rest/agile/1.0/sprint/${s2.id}`, { state: 'active', startDate: iso(0), endDate: iso(14) });
await sleep(1500);
await addTo(s2.id, late); // added mid-sprint
await j('POST', '/rest/agile/1.0/backlog/issue', { issues: [s2keys[18]] }); // removed mid-sprint
for (const k of s2keys.slice(0, 6)) { await move(k, 'In Progress'); await move(k, 'Done'); }
for (const k of s2keys.slice(6, 12)) await move(k, 'In Progress');
await move(s2keys[0], 'In Progress'); // reopened
console.log('sprint 2 active', s2.id);

// Sprint 3: future
const s3 = await j('POST', '/rest/agile/1.0/sprint', { name: 'FM Sprint 3', originBoardId: BOARD });
await addTo(s3.id, s3keys);
console.log('sprint 3 future', s3.id);

// Flag 3 issues as impediments (may fail if Flagged isn't editable)
for (const k of s2keys.slice(8, 11)) {
  try { await j('PUT', `/rest/api/3/issue/${k}`, { fields: { customfield_10021: [{ value: 'Impediment' }] } }); } catch (e) { console.log('flag failed', k, e.message.slice(0, 120)); break; }
}
// Blocker link
await j('POST', '/rest/api/3/issueLink', { type: { name: 'Blocks' }, inwardIssue: { key: s2keys[7] }, outwardIssue: { key: s2keys[9] } }).catch((e) => console.log('link failed', e.message.slice(0, 100)));
fs.writeFileSync('sprints-result.json', JSON.stringify({ s1: s1.id, s2: s2.id, s3: s3.id, s1keys, carry, s2keys, late, removed: s2keys[18], reopened: s2keys[0], s3keys }, null, 1));
console.log('done');
