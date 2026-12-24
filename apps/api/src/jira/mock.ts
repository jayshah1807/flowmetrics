// A fake Jira Cloud that speaks the real REST API shape, backed by synthetic data.
// Used by the "Demo" connection and by tests. It can also simulate Jira's
// bad days: rate limits, 500s, partial changelogs and repeating page tokens.
import { generateSyntheticJira, type SyntheticJira } from '@flowmetric/core';
import type { FetchLike } from './client.js';

export interface MockOptions {
  data?: SyntheticJira;
  pageSize?: number; // issues per search page
  inlineChangelog?: number; // histories included in search results (rest must be fetched separately)
  rateLimitFirst?: number; // first N requests return 429 with Retry-After
  repeatTokenBug?: boolean; // return the same nextPageToken forever (Jira bug)
  failPaths?: RegExp; // requests matching this return 500
  latencyMs?: number;
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

/** Tiny JQL subset: project = X / project in (A, B) / updated >= "yyyy/MM/dd HH:mm" / key in (...) */
function filterByJql(data: SyntheticJira, jql: string) {
  let issues = data.issues;
  const inList = jql.match(/project\s+in\s*\(([^)]+)\)/i);
  const eq = jql.match(/project\s*=\s*"?([A-Z][A-Z0-9_]*)"?/i);
  const keys = inList ? inList[1].split(',').map((s) => s.trim().replace(/"/g, '')) : eq ? [eq[1]] : null;
  if (keys) issues = issues.filter((i) => keys.includes(i.key.split('-')[0]));
  const upd = jql.match(/updated\s*>=\s*"(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2})"/i);
  if (upd) {
    const t = Date.UTC(+upd[1], +upd[2] - 1, +upd[3], +upd[4], +upd[5]);
    issues = issues.filter((i) => Date.parse(i.fields.updated.replace('+0000', 'Z')) >= t);
  }
  const keyIn = jql.match(/key\s+in\s*\(([^)]+)\)/i);
  if (keyIn) {
    const wanted = keyIn[1].split(',').map((s) => s.trim());
    issues = issues.filter((i) => wanted.includes(i.key));
  }
  if (/order by updated asc/i.test(jql)) issues = [...issues].sort((a, b) => a.fields.updated.localeCompare(b.fields.updated));
  return issues;
}

export function createMockJira(opts: MockOptions = {}) {
  const data = opts.data ?? generateSyntheticJira();
  const pageSize = opts.pageSize ?? 100;
  const inline = opts.inlineChangelog ?? 100;
  let requests = 0;
  const stats = { requests: 0, rateLimited: 0, changelogFetches: 0 };

  const fetch: FetchLike = async (url, init = {}) => {
    requests++;
    stats.requests++;
    if (opts.latencyMs) await new Promise((r) => setTimeout(r, opts.latencyMs));
    if (opts.rateLimitFirst && requests <= opts.rateLimitFirst) {
      stats.rateLimited++;
      return json({ errorMessages: ['Rate limit exceeded'] }, 429, { 'Retry-After': '0', 'RateLimit-Reason': 'jira-burst-based' });
    }
    const u = new URL(url, 'https://mock.atlassian.net');
    const path = u.pathname.replace(/^\/ex\/jira\/[^/]+/, '');
    if (opts.failPaths?.test(path)) return json({ errorMessages: ['Internal error'] }, 500);
    const method = init.method ?? 'GET';
    const q = u.searchParams;

    if (path === '/rest/api/3/myself') return json({ accountId: 'demo', displayName: 'Demo Admin', emailAddress: 'admin@example.com' });
    if (path === '/rest/api/3/field') return json(data.fields);
    if (path === '/rest/api/3/status') return json(['To Do', 'In Progress', 'In Review', 'Blocked', 'QA', 'Done'].map((name) => ({ name, statusCategory: { key: name === 'Done' ? 'done' : name === 'To Do' ? 'new' : 'indeterminate' } })));
    if (path === '/rest/api/3/project/search') {
      const startAt = Number(q.get('startAt') ?? 0);
      const max = Number(q.get('maxResults') ?? 50);
      const values = data.projects.slice(startAt, startAt + max);
      return json({ values, startAt, maxResults: max, total: data.projects.length, isLast: startAt + max >= data.projects.length });
    }
    if (path === '/rest/agile/1.0/board') {
      const key = q.get('projectKeyOrId');
      const values = data.boards.filter((b) => !key || b.location.projectKey === key);
      return json({ values, startAt: 0, maxResults: 50, total: values.length, isLast: true });
    }
    const cfgMatch = path.match(/^\/rest\/agile\/1\.0\/board\/(\d+)\/configuration$/);
    if (cfgMatch) return json({ id: Number(cfgMatch[1]), estimation: { type: 'field', field: { fieldId: 'customfield_10016', displayName: 'Story point estimate' } } });
    const sprintMatch = path.match(/^\/rest\/agile\/1\.0\/board\/(\d+)\/sprint$/);
    if (sprintMatch) {
      const all = data.sprintsByBoard[Number(sprintMatch[1])] ?? [];
      const startAt = Number(q.get('startAt') ?? 0);
      const max = Number(q.get('maxResults') ?? 50);
      const values = all.slice(startAt, startAt + max);
      return json({ values, startAt, maxResults: max, isLast: startAt + max >= all.length });
    }
    if (path === '/rest/api/3/search/jql' && method === 'POST') {
      const body = JSON.parse(init.body ?? '{}');
      const all = filterByJql(data, body.jql ?? '');
      const offset = body.nextPageToken ? Number(Buffer.from(body.nextPageToken, 'base64url').toString()) : 0;
      const max = Math.min(Number(body.maxResults ?? pageSize), pageSize);
      const slice = all.slice(offset, offset + max).map((i) => ({
        ...i,
        changelog: { startAt: 0, maxResults: inline, total: i.changelog.histories.length, histories: i.changelog.histories.slice(-inline) },
      }));
      const done = offset + max >= all.length;
      const token = opts.repeatTokenBug ? Buffer.from('0').toString('base64url') : Buffer.from(String(offset + max)).toString('base64url');
      return json({ issues: slice, ...(done && !opts.repeatTokenBug ? { isLast: true } : { nextPageToken: token, isLast: false }) });
    }
    const clMatch = path.match(/^\/rest\/api\/3\/issue\/([^/]+)\/changelog$/);
    if (clMatch) {
      stats.changelogFetches++;
      const issue = data.issues.find((i) => i.key === decodeURIComponent(clMatch[1]) || i.id === decodeURIComponent(clMatch[1]));
      if (!issue) return json({ errorMessages: ['Issue does not exist'] }, 404);
      const startAt = Number(q.get('startAt') ?? 0);
      const max = Number(q.get('maxResults') ?? 100);
      const values = issue.changelog.histories.slice(startAt, startAt + max);
      return json({ values, startAt, maxResults: max, total: issue.changelog.histories.length, isLast: startAt + max >= issue.changelog.histories.length });
    }
    if (path === '/rest/api/3/webhook' && method === 'POST') return json({ webhookRegistrationResult: [{ createdWebhookId: 1 }] });
    if (path === '/rest/api/3/webhook/refresh') return json({ expirationDate: new Date(Date.now() + 30 * 864e5).toISOString() });
    return json({ errorMessages: [`Mock Jira has no route for ${method} ${path}`] }, 404);
  };

  return { fetch, data, stats };
}

// One shared demo dataset per process (deterministic), so every demo org sees the same Jira
// Regenerated every 12 hours so "today" in the demo keeps moving with the real clock
let demoData: { data: SyntheticJira; at: number } | null = null;
export function demoJira() {
  if (!demoData || Date.now() - demoData.at > 12 * 3600_000) demoData = { data: generateSyntheticJira({ seed: 7 }), at: Date.now() };
  return createMockJira({ data: demoData.data, inlineChangelog: 30 });
}
