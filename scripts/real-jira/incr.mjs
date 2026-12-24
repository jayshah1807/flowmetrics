import fs from 'node:fs';
const { tok, org, integrationId } = JSON.parse(fs.readFileSync('session.json', 'utf8'));
const B = `http://localhost:4000/api/v1/orgs/${org}`, H = { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json', 'X-Requested-With': 'flowmetric' };
await fetch(`${B}/integrations/${integrationId}/sync`, { method: 'POST', headers: H, body: JSON.stringify({ mode: process.argv[2] ?? 'incremental' }) });
let i; do { await new Promise((r) => setTimeout(r, 1500)); i = (await (await fetch(`${B}/integrations`, { headers: H })).json()).integrations[0]; } while (i.sync_status === 'running');
const runs = await (await fetch(`${B}/integrations/${integrationId}/sync-runs`, { headers: H })).json();
console.log(JSON.stringify(runs.slice(0, 2).map((r) => ({ mode: r.mode, trigger: r.trigger, status: r.status, issues: r.issues_upserted, deleted: r.issues_deleted, calls: r.api_calls, secs: (Date.parse(r.finished_at) - Date.parse(r.started_at)) / 1000, warnings: r.warnings })), null, 0));
