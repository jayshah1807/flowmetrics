// k6 load test: 10,000 concurrent users browsing dashboards.
//
//   k6 run -e BASE_URL=https://your-app -e EMAIL=owner@flowmetric.dev -e PASSWORD=Demo@12345 loadtest/k6-10k.js
//   Quick check first:  k6 run -e VUS=200 -e HOLD=2m loadtest/k6-10k.js
//
// Each virtual user behaves like a person: opens the portfolio, a project, a tab or two, and reads for
// 5–15 seconds between clicks. 10k such users ≈ 1,000–1,500 requests/second.
// Run k6 from several machines (or k6 Cloud) for 10k VUs; one laptop can't open that many sockets.
// If all traffic comes from one IP, start the server with RATE_LIMIT_SCALE=1000 for the test only.
import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const BASE = __ENV.BASE_URL || 'http://localhost:4000';
const VUS = Number(__ENV.VUS || 10000);
const HOLD = __ENV.HOLD || '10m';
const dashboard = new Trend('dashboard_ms', true);
const errors = new Rate('errors');

export const options = {
  scenarios: {
    browse: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '3m', target: Math.round(VUS * 0.3) },
        { duration: '3m', target: VUS },
        { duration: HOLD, target: VUS },
        { duration: '2m', target: 0 },
      ],
      gracefulRampDown: '30s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'], // under 1% errors
    http_req_duration: ['p(95)<500', 'p(99)<1500'], // 95% of requests under 0.5 s
    dashboard_ms: ['p(95)<800'],
    errors: ['rate<0.01'],
  },
};

const JSON_HEADERS = { 'Content-Type': 'application/json', 'X-Requested-With': 'flowmetric' };

// Runs once: sign in and create a read-only API key that every virtual user shares
// (a load test shouldn't measure 10k logins hitting the login rate limit).
export function setup() {
  const login = http.post(`${BASE}/api/v1/auth/login`, JSON.stringify({ email: __ENV.EMAIL || 'owner@flowmetric.dev', password: __ENV.PASSWORD || 'Demo@12345' }), { headers: JSON_HEADERS });
  if (login.status !== 200) throw new Error(`login failed: ${login.status} ${login.body}`);
  const { accessToken, organizations } = login.json();
  const orgId = organizations[0].id;
  const auth = { ...JSON_HEADERS, Authorization: `Bearer ${accessToken}` };
  const key = http.post(`${BASE}/api/v1/orgs/${orgId}/api-keys`, JSON.stringify({ name: `k6 ${new Date().toISOString()}`, permissions: ['org:read', 'projects:read', 'projects:read_all', 'metrics:read', 'issues:read'], expiresInDays: 1 }), { headers: auth });
  if (key.status !== 201) throw new Error(`api key failed: ${key.status} ${key.body}`);
  const projects = http.get(`${BASE}/api/v1/orgs/${orgId}/projects`, { headers: auth }).json();
  return { orgId, key: key.json().key, keyId: key.json().id, accessToken, projectIds: projects.map((p) => p.id) };
}

export default function (data) {
  const h = { headers: { Authorization: `Bearer ${data.key}` } };
  const org = `${BASE}/api/v1/orgs/${data.orgId}`;
  const pid = data.projectIds[Math.floor(Math.random() * data.projectIds.length)];
  const days = [30, 90, 180][Math.floor(Math.random() * 3)];

  group('portfolio', () => {
    const r = http.get(`${org}/portfolio?days=${days}`, { ...h, tags: { name: 'portfolio' } });
    dashboard.add(r.timings.duration);
    errors.add(!check(r, { 'portfolio 200': (x) => x.status === 200 }));
  });
  sleep(3 + Math.random() * 7);

  group('project', () => {
    const responses = http.batch([
      ['GET', `${org}/projects/${pid}`, null, { ...h, tags: { name: 'project' } }],
      ['GET', `${org}/projects/${pid}/overview?days=${days}`, null, { ...h, tags: { name: 'overview' } }],
      ['GET', `${org}/projects/${pid}/trend`, null, { ...h, tags: { name: 'trend' } }],
    ]);
    for (const r of responses) errors.add(!check(r, { 'project 200': (x) => x.status === 200 }));
    dashboard.add(responses[1].timings.duration);
  });
  sleep(5 + Math.random() * 10);

  const tab = Math.random();
  if (tab < 0.4) {
    const r = http.get(`${org}/projects/${pid}/flow?days=${days}`, { ...h, tags: { name: 'flow' } });
    errors.add(!check(r, { 'flow 200': (x) => x.status === 200 }));
  } else if (tab < 0.7) {
    const r = http.get(`${org}/projects/${pid}/issues?limit=50&sort=health`, { ...h, tags: { name: 'issues' } });
    errors.add(!check(r, { 'issues 200': (x) => x.status === 200 }));
  } else {
    const r = http.get(`${org}/projects/${pid}/sprints`, { ...h, tags: { name: 'sprints' } });
    errors.add(!check(r, { 'sprints 200': (x) => x.status === 200 }));
  }
  sleep(5 + Math.random() * 10);
}

// Clean up: revoke the test key
export function teardown(data) {
  http.del(`${BASE}/api/v1/orgs/${data.orgId}/api-keys/${data.keyId}`, null, { headers: { Authorization: `Bearer ${data.accessToken}`, 'X-Requested-With': 'flowmetric' } });
}
