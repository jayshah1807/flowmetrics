import fs from 'node:fs';
import { SITE, EMAIL, TOKEN } from './jira.mjs';
const B = 'http://localhost:4000/api/v1', H = { 'Content-Type': 'application/json', 'X-Requested-With': 'flowmetric' };
const call = async (m, p, body, tok) => { const r = await fetch(B + p, { method: m, headers: { ...H, ...(tok ? { Authorization: `Bearer ${tok}` } : {}) }, body: body ? JSON.stringify(body) : undefined }); const t = await r.text(); let d; try { d = JSON.parse(t); } catch { d = t; } if (!r.ok) throw new Error(`${m} ${p} ${r.status} ${t.slice(0, 400)}`); return d; };
let s;
try { s = await call('POST', '/auth/register', { name: 'Jay Shah', email: 'jay.test@flowmetric.dev', password: process.env.FM_TEST_PASSWORD ?? 'RealJira2026x', organizationName: 'Jay Real Jira' }); }
catch { s = await call('POST', '/auth/login', { email: 'jay.test@flowmetric.dev', password: process.env.FM_TEST_PASSWORD ?? 'RealJira2026x' }); }
const tok = s.accessToken, org = (s.organizations ?? s.orgs)[0].id;
const t0 = Date.now();
const integ = await call('POST', `/orgs/${org}/integrations`, { type: 'api_token', siteUrl: SITE + '/', email: EMAIL, apiToken: TOKEN }, tok);
let i; do { await new Promise((r) => setTimeout(r, 2000)); i = (await call('GET', `/orgs/${org}/integrations`, null, tok)).integrations[0]; } while (i.sync_status === 'running' || !i.last_sync_at && Date.now() - t0 < 120000);
console.log('sync', i.status, i.sync_status, 'in', ((Date.now() - t0) / 1000).toFixed(1) + 's', 'error:', i.last_error);
const runs = await call('GET', `/orgs/${org}/integrations/${i.id}/sync-runs`, null, tok); console.log('run', JSON.stringify(runs[0]));
fs.writeFileSync('session.json', JSON.stringify({ tok, org, integrationId: i.id }));
