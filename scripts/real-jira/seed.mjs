// Seeds 100 issues into FM: 6 epics + 94 stories/bugs/tasks, estimates, AC, sprints, transitions.
import fs from 'node:fs';
import { j } from './jira.mjs';
let s = 42; const rnd = () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = (a) => a[Math.floor(rnd() * a.length)];
const me = await j('GET', '/rest/api/3/myself');
const BOARD = 3, SP = 'customfield_10036';
const adf = (paras) => ({ type: 'doc', version: 1, content: paras.map((p) => Array.isArray(p) ? { type: 'bulletList', content: p.map((t) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })) } : { type: 'paragraph', content: [{ type: 'text', text: p }] }) });
const AREAS = ['Login & SSO', 'Billing', 'Search', 'Notifications', 'Reporting', 'Mobile app'];
const VERBS = ['Add', 'Improve', 'Refactor', 'Support', 'Validate', 'Cache', 'Paginate', 'Localize', 'Audit', 'Export'];
const THINGS = ['user profile page', 'invoice PDF', 'search results', 'email digest', 'admin dashboard', 'password reset flow', 'webhook retries', 'CSV import', 'role picker', 'activity feed', 'session timeout', 'dark mode'];
const BUGS = ['crashes when list is empty', 'shows wrong total after refund', 'times out on large accounts', 'loses filter on back button', 'double-sends notification', 'renders blank on Safari', 'rounds currency incorrectly', 'ignores timezone'];
const created = [];
const mk = async (fields) => { const r = await j('POST', '/rest/api/3/issue', { fields: { project: { key: 'FM' }, labels: ['fm-test'], ...fields } }); created.push(r.key); return r.key; };

// 1) Epics
const epics = [];
for (const a of AREAS) epics.push(await mk({ issuetype: { name: 'Epic' }, summary: `${a} revamp`, description: adf([`Everything needed to modernise ${a.toLowerCase()} this quarter.`]) }));
console.log('epics', epics.join(','));

// 2) 94 work items
const plan = [...Array(70).fill('Story'), ...Array(16).fill('Bug'), ...Array(8).fill('Task')].sort(() => rnd() - 0.5);
const items = [];
for (let i = 0; i < plan.length; i++) {
  const type = plan[i], area = Math.floor(rnd() * AREAS.length);
  const summary = type === 'Bug' ? `${pick(THINGS)} ${pick(BUGS)}` : `${pick(VERBS)} ${pick(THINGS)} (${AREAS[area]})`;
  const quality = rnd();
  const desc = quality < 0.6
    ? adf([`As a customer I want to ${summary.toLowerCase()} so that my work is faster.`, 'Acceptance criteria:', ['Works for admins and members', 'Has unit and e2e tests', 'Documented in the changelog']])
    : quality < 0.85 ? adf([`Context: ${summary}. Details to be agreed with design.`]) : undefined;
  const f = { issuetype: { name: type }, summary, priority: { name: pick(type === 'Bug' ? ['Highest', 'High', 'High', 'Medium'] : ['High', 'Medium', 'Medium', 'Low']) } };
  if (desc) f.description = desc;
  if (rnd() < 0.85) f.parent = { key: epics[area] };
  if (rnd() < 0.6) f.assignee = { accountId: me.accountId };
  if (rnd() < 0.12) f.duedate = new Date(Date.now() - (2 + Math.floor(rnd() * 10)) * 864e5).toISOString().slice(0, 10); // overdue
  else if (rnd() < 0.2) f.duedate = new Date(Date.now() + (5 + Math.floor(rnd() * 30)) * 864e5).toISOString().slice(0, 10);
  const key = await mk(f);
  // Estimate through the board (works even when the field isn't on the screen)
  const est = type === 'Story' ? (rnd() < 0.8 ? pick([1, 2, 3, 3, 5, 5, 8, 13, 21]) : null) : type === 'Bug' ? (rnd() < 0.5 ? pick([1, 2, 3]) : null) : (rnd() < 0.6 ? pick([1, 2]) : null);
  if (est !== null) await j('PUT', `/rest/agile/1.0/issue/${key}/estimation?boardId=${BOARD}`, { value: String(est) });
  items.push({ key, type, est });
  if (i % 20 === 19) console.log('created', i + 1);
}
fs.writeFileSync('seed-result.json', JSON.stringify({ epics, items }, null, 1));
console.log('total created', created.length);
