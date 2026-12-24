import fs from 'node:fs';
import { j } from './jira.mjs';
const s = JSON.parse(fs.readFileSync('sprints-result.json', 'utf8'));
const { items } = JSON.parse(fs.readFileSync('seed-result.json', 'utf8'));
const backlog = items.slice(52).map((i) => i.key); // never planned in a sprint
const addNow = backlog.slice(0, 2), removeNow = s.s2keys[15];
await j('POST', `/rest/agile/1.0/sprint/${s.s2}/issue`, { issues: addNow });
await j('POST', '/rest/agile/1.0/backlog/issue', { issues: [removeNow] });
// More real work: finish two more, start one more
const tr = async (k, to) => { const t = await j('GET', `/rest/api/3/issue/${k}/transitions`); await j('POST', `/rest/api/3/issue/${k}/transitions`, { transition: { id: t.transitions.find((x) => x.to.name === to).id } }); };
await tr(s.s2keys[6], 'Done'); await tr(s.s2keys[7], 'Done'); await tr(s.s2keys[12], 'In Progress');
// Edit a summary and delete one backlog issue to test incremental sync + deletion
await j('PUT', `/rest/api/3/issue/${backlog[5]}`, { fields: { summary: 'EDITED: checkout page loads slowly' } });
await j('DELETE', `/rest/api/3/issue/${backlog[6]}`);
fs.writeFileSync('midsprint-result.json', JSON.stringify({ addNow, removeNow, edited: backlog[5], deleted: backlog[6] }));
console.log({ addNow, removeNow, edited: backlog[5], deleted: backlog[6] });
