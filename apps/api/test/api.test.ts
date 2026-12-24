// End-to-end API tests: real Express app + real Postgres (PGlite, in memory) + mock Jira.
process.env.DATABASE_URL = 'memory://';
process.env.SEED_DEMO = 'false';

import { beforeAll, describe, expect, test } from 'vitest';
import request from 'supertest';
import { setDb } from '../src/context.js';
import { createDb, type Db } from '../src/db/index.js';
import { migrate } from '../src/db/migrations.js';
import { createApp } from '../src/app.js';
import { DEMO_PASSWORD, seedDemo } from '../src/services/demo.js';
import { resetRateLimits } from '../src/lib/ratelimit.js';
import { JiraClient, JiraRateLimitError } from '../src/jira/client.js';
import { createMockJira } from '../src/jira/mock.js';
import { runSync } from '../src/jira/sync.js';
import { hmacSha256 } from '../src/lib/crypto.js';
import { toCsv } from '../src/lib/validate.js';
import { isPrivateIp } from '../src/lib/net.js';

let db: Db;
const app = () => createApp();
let orgId = '';
const tokens: Record<string, string> = {};
const H = (t: string) => ({ Authorization: `Bearer ${t}` });

async function login(email: string, password = DEMO_PASSWORD) {
  const res = await request(app()).post('/api/v1/auth/login').send({ email, password });
  return res;
}

beforeAll(async () => {
  db = await createDb('memory://');
  setDb(db);
  await migrate(db);
  const seeded = await seedDemo();
  orgId = seeded!.orgId;
  for (const role of ['owner', 'admin', 'manager', 'member', 'viewer']) {
    const res = await login(`${role}@flowmetric.dev`);
    expect(res.status).toBe(200);
    tokens[role] = res.body.accessToken;
  }
});

describe('auth', () => {
  test('register validates password strength and duplicate email', async () => {
    resetRateLimits();
    const weak = await request(app()).post('/api/v1/auth/register').send({ name: 'X', email: 'x@example.com', password: 'short', organizationName: 'X Co' });
    expect(weak.status).toBe(400);
    const ok = await request(app()).post('/api/v1/auth/register').send({ name: 'Bea', email: 'Bea@Example.com', password: 'Str0ngPassw0rd', organizationName: 'Bea Inc' });
    expect(ok.status).toBe(201);
    expect(ok.body.organizations[0].role_key).toBe('owner');
    const dup = await request(app()).post('/api/v1/auth/register').send({ name: 'Bea', email: 'bea@example.com', password: 'Str0ngPassw0rd', organizationName: 'Again' });
    expect(dup.status).toBe(409);
  });

  test('wrong password is generic, and the account locks after 5 failures', async () => {
    resetRateLimits();
    await request(app()).post('/api/v1/auth/register').send({ name: 'Lock', email: 'lock@example.com', password: 'Str0ngPassw0rd', organizationName: 'Lock Co' });
    const unknown = await login('nobody@example.com', 'whatever');
    expect(unknown.status).toBe(401);
    for (let i = 0; i < 5; i++) {
      resetRateLimits();
      expect((await login('lock@example.com', 'Wrong-password1')).status).toBe(401);
    }
    resetRateLimits();
    expect((await login('lock@example.com', 'Str0ngPassw0rd')).status).toBe(423);
  });

  test('refresh rotates the cookie; reusing an old one revokes the whole session', async () => {
    resetRateLimits();
    const agent = request.agent(app());
    const first = await agent.post('/api/v1/auth/login').send({ email: 'viewer@flowmetric.dev', password: DEMO_PASSWORD });
    const oldCookie = first.headers['set-cookie'][0].split(';')[0];
    expect((await agent.post('/api/v1/auth/refresh').send()).status).toBe(403); // missing CSRF header
    const second = await agent.post('/api/v1/auth/refresh').set('X-Requested-With', 'flowmetric');
    expect(second.status).toBe(200);
    // Attacker replays the first cookie
    const replay = await request(app()).post('/api/v1/auth/refresh').set('X-Requested-With', 'flowmetric').set('Cookie', oldCookie);
    expect(replay.status).toBe(401);
    // ...which also kills the legitimate, newer session
    const after = await agent.post('/api/v1/auth/refresh').set('X-Requested-With', 'flowmetric');
    expect(after.status).toBe(401);
  });

  test('no token → 401, garbage token → 401', async () => {
    expect((await request(app()).get('/api/v1/auth/me')).status).toBe(401);
    expect((await request(app()).get('/api/v1/auth/me').set(H('nope'))).status).toBe(401);
  });
});

describe('demo data, sync and metrics', () => {
  test('the demo synced six projects through the Jira adapter', async () => {
    const { rows } = await db.query('SELECT key, data_version FROM projects WHERE org_id = $1 ORDER BY key', [orgId]);
    expect(rows.map((r) => r.key)).toEqual(['API', 'DATA', 'MOB', 'OPS', 'PLAT', 'WEB']);
    const issues = await db.query('SELECT count(*)::int AS n FROM issues WHERE org_id = $1', [orgId]);
    expect(issues.rows[0].n).toBeGreaterThan(600);
    const run = await db.query("SELECT status, warnings FROM sync_runs WHERE org_id = $1 ORDER BY started_at DESC LIMIT 1", [orgId]);
    expect(run.rows[0].status).toBe('succeeded');
  });

  test('portfolio, overview, flow, sprints, trend and forecast respond with real numbers', async () => {
    const portfolio = await request(app()).get(`/api/v1/orgs/${orgId}/portfolio`).set(H(tokens.owner));
    expect(portfolio.status).toBe(200);
    expect(portfolio.body.projects).toHaveLength(6);
    expect(portfolio.body.trend.length).toBeGreaterThan(100); // 30-day backfill × 6 projects
    const pid = portfolio.body.projects[0].id;
    const overview = await request(app()).get(`/api/v1/orgs/${orgId}/projects/${pid}/overview`).set(H(tokens.owner));
    expect(overview.body.health.components).toHaveLength(5);
    const flow = await request(app()).get(`/api/v1/orgs/${orgId}/projects/${pid}/flow?from=2026-01-01&to=2025-01-01`).set(H(tokens.owner)); // reversed range is fixed, not an error
    expect(flow.status).toBe(200);
    expect(flow.body.cfd.length).toBeGreaterThan(30);
    const sprints = await request(app()).get(`/api/v1/orgs/${orgId}/projects/${pid}/sprints`).set(H(tokens.owner));
    const active = sprints.body.sprints.find((s: any) => s.state === 'active');
    const report = await request(app()).get(`/api/v1/orgs/${orgId}/projects/${pid}/sprints/${active.id}`).set(H(tokens.owner));
    expect(report.body.report.burndown.length).toBeGreaterThan(0);
    const fc = await request(app()).post(`/api/v1/orgs/${orgId}/projects/${pid}/forecast`).set(H(tokens.owner)).send({ mode: 'when', items: 25 });
    expect(fc.status).toBe(200);
    expect(fc.body.p85Days).toBeGreaterThanOrEqual(fc.body.p50Days);
    const past = await request(app()).post(`/api/v1/orgs/${orgId}/projects/${pid}/forecast`).set(H(tokens.owner)).send({ mode: 'how_many', targetDate: '2020-01-01' });
    expect(past.status).toBe(400);
  });

  test('issues grid: filters, search escaping, keyset pagination without duplicates', async () => {
    const { rows } = await db.query("SELECT id FROM projects WHERE org_id = $1 AND key = 'WEB'", [orgId]);
    const base = `/api/v1/orgs/${orgId}/projects/${rows[0].id}/issues`;
    const seen = new Set<string>();
    let cursor: string | null = null;
    let total = 0;
    do {
      const res: any = await request(app()).get(`${base}?limit=40&sort=health${cursor ? `&cursor=${cursor}` : ''}`).set(H(tokens.owner));
      expect(res.status).toBe(200);
      total = res.body.total;
      for (const i of res.body.items) {
        expect(seen.has(i.id)).toBe(false);
        seen.add(i.id);
      }
      cursor = res.body.nextCursor;
    } while (cursor);
    expect(seen.size).toBe(total);
    const missing = await request(app()).get(`${base}?problem=missing_estimate&status=todo`).set(H(tokens.owner));
    expect(missing.body.items.every((i: any) => i.problems.includes('missing_estimate'))).toBe(true);
    expect((await request(app()).get(`${base}?q=${encodeURIComponent("%_'; DROP TABLE issues;--")}`).set(H(tokens.owner))).status).toBe(200);
    expect((await request(app()).get(`${base}?problem=not_a_rule`).set(H(tokens.owner))).status).toBe(400);
  });
});

describe('RBAC and tenancy', () => {
  test('members only see their team projects; managers see everything', async () => {
    const keys = async (role: string) => (await request(app()).get(`/api/v1/orgs/${orgId}/projects`).set(H(tokens[role]))).body.map((p: any) => p.key).sort();
    expect(await keys('member')).toEqual(['MOB', 'WEB']);
    expect(await keys('viewer')).toEqual(['DATA', 'OPS']);
    expect(await keys('manager')).toHaveLength(6);
  });

  test("a project outside your teams is a 404, not a 403 (we don't leak that it exists)", async () => {
    const { rows } = await db.query("SELECT id FROM projects WHERE org_id = $1 AND key = 'PLAT'", [orgId]);
    expect((await request(app()).get(`/api/v1/orgs/${orgId}/projects/${rows[0].id}/overview`).set(H(tokens.member))).status).toBe(404);
  });

  test('permission checks on actions', async () => {
    const { rows } = await db.query("SELECT id FROM projects WHERE org_id = $1 AND key = 'DATA'", [orgId]);
    expect((await request(app()).get(`/api/v1/orgs/${orgId}/projects/${rows[0].id}/issues.csv`).set(H(tokens.viewer))).status).toBe(403);
    expect((await request(app()).get(`/api/v1/orgs/${orgId}/audit`).set(H(tokens.member))).status).toBe(403);
    expect((await request(app()).get(`/api/v1/orgs/${orgId}/audit`).set(H(tokens.admin))).status).toBe(200);
    expect((await request(app()).delete(`/api/v1/orgs/${orgId}`).set(H(tokens.admin)).send({ confirmName: 'Acme Corp (Demo)' })).status).toBe(403);
  });

  test('another org cannot see this org at all', async () => {
    resetRateLimits();
    const other = await request(app()).post('/api/v1/auth/register').send({ name: 'Eve', email: 'eve@evil.test', password: 'Str0ngPassw0rd', organizationName: 'Evil Corp' });
    const t = other.body.accessToken;
    expect((await request(app()).get(`/api/v1/orgs/${orgId}`).set(H(t))).status).toBe(404);
    expect((await request(app()).get(`/api/v1/orgs/${orgId}/portfolio`).set(H(t))).status).toBe(404);
    expect((await request(app()).get(`/api/v1/orgs/not-a-uuid/portfolio`).set(H(t))).status).toBe(404);
  });

  test('no privilege escalation through invites, roles or role changes', async () => {
    const roles = (await request(app()).get(`/api/v1/orgs/${orgId}/roles`).set(H(tokens.admin))).body;
    const byKey = (k: string) => roles.find((r: any) => r.key === k).id;
    // Manager can invite, but not as admin
    expect((await request(app()).post(`/api/v1/orgs/${orgId}/invitations`).set(H(tokens.manager)).send({ email: 'new@x.com', roleId: byKey('admin') })).status).toBe(403);
    expect((await request(app()).post(`/api/v1/orgs/${orgId}/invitations`).set(H(tokens.manager)).send({ email: 'new@x.com', roleId: byKey('member') })).status).toBe(201);
    // Admin can't make someone owner, or change their own role
    const members = (await request(app()).get(`/api/v1/orgs/${orgId}/members`).set(H(tokens.admin))).body;
    const memberId = members.find((m: any) => m.email === 'member@flowmetric.dev').id;
    const adminId = members.find((m: any) => m.email === 'admin@flowmetric.dev').id;
    expect((await request(app()).patch(`/api/v1/orgs/${orgId}/members/${memberId}`).set(H(tokens.admin)).send({ roleId: byKey('owner') })).status).toBe(403);
    expect((await request(app()).patch(`/api/v1/orgs/${orgId}/members/${adminId}`).set(H(tokens.admin)).send({ roleId: byKey('owner') })).status).toBe(403);
    // Built-in roles are read-only; custom roles can't include org:delete
    expect((await request(app()).patch(`/api/v1/orgs/${orgId}/roles/${byKey('viewer')}`).set(H(tokens.admin)).send({ name: 'Hacked' })).status).toBe(403);
    expect((await request(app()).post(`/api/v1/orgs/${orgId}/roles`).set(H(tokens.admin)).send({ name: 'Bad', permissions: ['org:delete'] })).status).toBe(400);
  });

  test('custom role lifecycle: create, assign, delete needs reassignment', async () => {
    const created = await request(app()).post(`/api/v1/orgs/${orgId}/roles`).set(H(tokens.admin)).send({ name: 'Analyst', permissions: ['org:read', 'projects:read', 'projects:read_all', 'metrics:read', 'issues:read', 'exports:create'] });
    expect(created.status).toBe(201);
    const members = (await request(app()).get(`/api/v1/orgs/${orgId}/members`).set(H(tokens.admin))).body;
    const viewerId = members.find((m: any) => m.email === 'viewer@flowmetric.dev').id;
    expect((await request(app()).patch(`/api/v1/orgs/${orgId}/members/${viewerId}`).set(H(tokens.admin)).send({ roleId: created.body.id })).status).toBe(204);
    // The change applies immediately (permissions are read per request)
    expect((await request(app()).get(`/api/v1/orgs/${orgId}/projects`).set(H(tokens.viewer))).body).toHaveLength(6);
    const del = await request(app()).delete(`/api/v1/orgs/${orgId}/roles/${created.body.id}`).set(H(tokens.admin));
    expect(del.status).toBe(409);
    const roles = (await request(app()).get(`/api/v1/orgs/${orgId}/roles`).set(H(tokens.admin))).body;
    const viewerRole = roles.find((r: any) => r.key === 'viewer').id;
    expect((await request(app()).delete(`/api/v1/orgs/${orgId}/roles/${created.body.id}?reassignTo=${viewerRole}`).set(H(tokens.admin))).status).toBe(204);
  });

  test('the last owner cannot leave or be demoted', async () => {
    const me = (await request(app()).get('/api/v1/auth/me').set(H(tokens.owner))).body.user.id;
    expect((await request(app()).delete(`/api/v1/orgs/${orgId}/members/${me}`).set(H(tokens.owner))).status).toBe(409);
  });
});

describe('API keys', () => {
  test('scoped key works, cannot exceed the creator, and revocation is immediate', async () => {
    const tooMuch = await request(app()).post(`/api/v1/orgs/${orgId}/api-keys`).set(H(tokens.admin)).send({ name: 'Bad', permissions: ['org:delete'] });
    expect(tooMuch.status).toBe(403);
    const k = await request(app()).post(`/api/v1/orgs/${orgId}/api-keys`).set(H(tokens.admin)).send({ name: 'BI tool', permissions: ['metrics:read', 'projects:read', 'projects:read_all'] });
    expect(k.status).toBe(201);
    expect(k.body.key).toMatch(/^fm_live_/);
    expect((await request(app()).get(`/api/v1/orgs/${orgId}/portfolio`).set(H(k.body.key))).status).toBe(200);
    expect((await request(app()).get(`/api/v1/orgs/${orgId}/members`).set(H(k.body.key))).status).toBe(403); // not granted
    await request(app()).delete(`/api/v1/orgs/${orgId}/api-keys/${k.body.id}`).set(H(tokens.admin));
    expect((await request(app()).get(`/api/v1/orgs/${orgId}/portfolio`).set(H(k.body.key))).status).toBe(401);
    expect((await request(app()).get(`/api/v1/orgs/${orgId}/portfolio`).set(H('fm_live_abc_wrong'))).status).toBe(401);
  });
});

describe('Jira client resilience', () => {
  test('retries 429 using Retry-After, then succeeds', async () => {
    const mock = createMockJira({ rateLimitFirst: 2 });
    const c = new JiraClient({ baseUrl: 'https://x.atlassian.net', auth: { kind: 'basic', email: 'a', apiToken: 'b' }, fetch: mock.fetch, sleep: async () => {} });
    expect((await c.myself()).accountId).toBe('demo');
    expect(mock.stats.rateLimited).toBe(2);
  });

  test('hourly quota exhaustion stops immediately instead of hammering Jira', async () => {
    const fetch = async () => new Response('{}', { status: 429, headers: { 'RateLimit-Reason': 'jira-quota-tenant-based', 'X-RateLimit-Reset': '2026-12-24T13:00Z' } });
    const c = new JiraClient({ baseUrl: 'https://x.atlassian.net', auth: { kind: 'basic', email: 'a', apiToken: 'b' }, fetch, sleep: async () => {} });
    await expect(c.myself()).rejects.toBeInstanceOf(JiraRateLimitError);
  });

  test('stops when Jira repeats the same nextPageToken (known bug)', async () => {
    const mock = createMockJira({ repeatTokenBug: true, pageSize: 10 });
    const c = new JiraClient({ baseUrl: 'https://x.atlassian.net', auth: { kind: 'basic', email: 'a', apiToken: 'b' }, fetch: mock.fetch });
    let pages = 0;
    for await (const _ of c.searchIssues('project = "WEB"', ['summary'])) pages++;
    expect(pages).toBe(2); // first page + the repeated one, then the guard stops it
  });

  test('sync fetches full changelogs when search returns only part of them', async () => {
    const mock = createMockJira({ inlineChangelog: 2, pageSize: 50 });
    const { rows } = await db.query("SELECT id FROM integrations WHERE org_id = $1 AND auth_type = 'demo'", [orgId]);
    const client = new JiraClient({ baseUrl: 'https://x.atlassian.net', auth: { kind: 'basic', email: 'a', apiToken: 'b' }, fetch: mock.fetch });
    const r = await runSync(rows[0].id, { mode: 'full', trigger: 'test', client });
    expect(r.issues).toBeGreaterThan(600);
    expect(mock.stats.changelogFetches).toBeGreaterThan(100);
    // A second sync while one runs is refused
    await db.query("UPDATE integrations SET sync_status = 'running', sync_started_at = now() WHERE id = $1", [rows[0].id]);
    await expect(runSync(rows[0].id, { trigger: 'test', client })).rejects.toThrow(/already running/);
    await db.query("UPDATE integrations SET sync_status = 'idle' WHERE id = $1", [rows[0].id]);
  });
});

describe('webhooks and security', () => {
  test('webhooks require a valid signature; issue_deleted removes the issue', async () => {
    const { rows } = await db.query("SELECT id, webhook_secret FROM integrations WHERE org_id = $1", [orgId]);
    const { id, webhook_secret } = rows[0];
    const victim = (await db.query("SELECT external_id FROM issues WHERE org_id = $1 LIMIT 1", [orgId])).rows[0].external_id;
    const payload = JSON.stringify({ webhookEvent: 'jira:issue_deleted', issue: { id: victim } });
    expect((await request(app()).post(`/api/v1/webhooks/jira/${id}`).set('Content-Type', 'application/json').send(payload)).status).toBe(401);
    expect((await request(app()).post(`/api/v1/webhooks/jira/${id}`).set('Content-Type', 'application/json').set('X-Hub-Signature', 'sha256=deadbeef').send(payload)).status).toBe(401);
    const ok = await request(app()).post(`/api/v1/webhooks/jira/${id}`).set('Content-Type', 'application/json').set('X-Hub-Signature', `sha256=${hmacSha256(webhook_secret, payload)}`).send(payload);
    expect(ok.status).toBe(202);
    expect((await db.query('SELECT 1 FROM issues WHERE external_id = $1', [victim])).rows).toHaveLength(0);
  });

  test('SSRF: only real Jira Cloud hosts and public https webhooks are accepted', async () => {
    resetRateLimits();
    for (const siteUrl of ['http://localhost:5432', 'https://169.254.169.254', 'https://evil.com', 'https://atlassian.net.evil.com']) {
      const r = await request(app()).post(`/api/v1/orgs/${orgId}/integrations`).set(H(tokens.owner)).send({ type: 'api_token', siteUrl, email: 'a@b.com', apiToken: 'x'.repeat(20) });
      expect(r.status).toBe(400);
    }
    const slack = await request(app()).post(`/api/v1/orgs/${orgId}/alerts`).set(H(tokens.owner)).send({ name: 'x', metric: 'open_bugs', operator: 'gt', threshold: 1, channels: { inApp: true, slackWebhookUrl: 'https://evil.com/hook' } });
    expect(slack.status).toBe(400);
    expect(isPrivateIp('10.1.2.3') && isPrivateIp('127.0.0.1') && isPrivateIp('::1') && !isPrivateIp('8.8.8.8')).toBe(true);
  });

  test('CSV exports neutralize spreadsheet formulas', () => {
    expect(toCsv([{ a: '=HYPERLINK("http://evil")' }], ['a'])).toContain(`"'=HYPERLINK(""http://evil"")"`);
  });

  test('alert rules: create, dry-run, and audit trail', async () => {
    const r = await request(app()).post(`/api/v1/orgs/${orgId}/alerts`).set(H(tokens.manager)).send({ name: 'Bugs piling up', metric: 'open_bugs', operator: 'gt', threshold: 0 });
    expect(r.status).toBe(201);
    const dry = await request(app()).post(`/api/v1/orgs/${orgId}/alerts/${r.body.id}/test`).set(H(tokens.manager));
    expect(dry.body.length).toBe(6);
    expect(dry.body.some((x: any) => x.wouldTrigger)).toBe(true);
    const audit = await request(app()).get(`/api/v1/orgs/${orgId}/audit?action=alert.`).set(H(tokens.owner));
    expect(audit.body.items.some((i: any) => i.action === 'alert.created')).toBe(true);
  });

  test('security headers, request ids, unknown routes', async () => {
    const res = await request(app()).get('/healthz');
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect((await request(app()).get('/api/v1/nope').set(H(tokens.owner))).status).toBe(404);
    expect((await request(app()).post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{bad json')).status).toBe(400);
  });
});

describe('audit of security events', () => {
  test('sign-ins, failed sign-ins and no-cookie refresh behave as expected', async () => {
    resetRateLimits();
    const noCookie = await request(app()).post('/api/v1/auth/refresh').set('X-Requested-With', 'flowmetric');
    expect(noCookie.status).toBe(204);
    await request(app()).post('/api/v1/auth/login').send({ email: 'admin@flowmetric.dev', password: 'wrong-password-1' });
    const ok = await request(app()).post('/api/v1/auth/login').send({ email: 'owner@flowmetric.dev', password: 'Demo@12345' });
    expect(ok.status).toBe(200);
    const orgId = ok.body.organizations[0].id;
    const log = await request(app()).get(`/api/v1/orgs/${orgId}/audit?action=user.`).set('Authorization', `Bearer ${ok.body.accessToken}`);
    const actions = log.body.items.map((i: any) => i.action);
    expect(actions).toContain('user.login');
    expect(actions).toContain('user.login_failed');
  });
});

describe('outgoing alert webhooks', () => {
  test('are signed per organization and the signature verifies', async () => {
    const { signWebhook, webhookSigningSecret } = await import('../src/services/alerts.js');
    const body = JSON.stringify({ event: 'alert.triggered', value: 42 });
    const { timestamp, signature } = signWebhook('org-a', body, 1700000000);
    expect(signature).toBe(`sha256=${hmacSha256(webhookSigningSecret('org-a'), `${timestamp}.${body}`)}`);
    expect(webhookSigningSecret('org-a')).not.toBe(webhookSigningSecret('org-b'));
    expect(signWebhook('org-a', body + ' ', 1700000000).signature).not.toBe(signature);
  });
});
