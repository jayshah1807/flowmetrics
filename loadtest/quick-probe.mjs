// Quick throughput probe without k6: N workers hit the dashboard endpoints with no think time.
//   node loadtest/quick-probe.mjs http://localhost:4000 200 20
// (base URL, concurrent connections, seconds). Start the server with RATE_LIMIT_SCALE=1000 first.
const [BASE = 'http://localhost:4000', CONC = '100', SECS = '15'] = process.argv.slice(2);
const H = { 'Content-Type': 'application/json', 'X-Requested-With': 'flowmetric' };

const login = await (await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: H, body: JSON.stringify({ email: 'owner@flowmetric.dev', password: 'Demo@12345' }) })).json();
const orgId = login.organizations[0].id;
const auth = { ...H, Authorization: `Bearer ${login.accessToken}` };
const key = await (await fetch(`${BASE}/api/v1/orgs/${orgId}/api-keys`, { method: 'POST', headers: auth, body: JSON.stringify({ name: 'probe', permissions: ['org:read', 'projects:read', 'projects:read_all', 'metrics:read', 'issues:read'], expiresInDays: 1 }) })).json();
const projects = await (await fetch(`${BASE}/api/v1/orgs/${orgId}/projects`, { headers: auth })).json();
const h = { Authorization: `Bearer ${key.key}` };
const org = `${BASE}/api/v1/orgs/${orgId}`;
const paths = () => {
  const p = projects[Math.floor(Math.random() * projects.length)].id;
  return [`${org}/portfolio`, `${org}/projects/${p}/overview`, `${org}/projects/${p}/flow`, `${org}/projects/${p}/issues?limit=50`, `${org}/projects/${p}/sprints`, `${org}/projects/${p}/trend`];
};

const lat = [];
let ok = 0, fail = 0;
const end = Date.now() + Number(SECS) * 1000;
async function worker() {
  while (Date.now() < end) {
    const list = paths();
    const url = list[Math.floor(Math.random() * list.length)];
    const t = performance.now();
    try {
      const r = await fetch(url, { headers: h });
      await r.arrayBuffer();
      r.ok ? ok++ : fail++;
    } catch {
      fail++;
    }
    lat.push(performance.now() - t);
  }
}
await Promise.all(Array.from({ length: Number(CONC) }, worker));
await fetch(`${org}/api-keys/${key.id}`, { method: 'DELETE', headers: auth });
lat.sort((a, b) => a - b);
const q = (p) => lat[Math.min(lat.length - 1, Math.floor(p * lat.length))].toFixed(1);
console.log(JSON.stringify({ connections: Number(CONC), seconds: Number(SECS), requests: ok + fail, rps: Math.round((ok + fail) / Number(SECS)), errors: fail, p50_ms: q(0.5), p95_ms: q(0.95), p99_ms: q(0.99) }));
