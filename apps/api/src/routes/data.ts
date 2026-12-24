// Read APIs behind the dashboards: portfolio, projects, sprints, flow, forecasts, issues.
import { Router } from 'express';
import { z } from 'zod';
import {
  dailyThroughput, dayKey, DAY_MS, forecastHowMany, forecastWhen, HEALTH_RULES, inSprintAt, sprintReport, ticketHealth, velocity, workingSamples, type HealthRuleId,
} from '@flowmetric/core';
import { getDb } from '../context.js';
import { audit } from '../lib/audit.js';
import { badRequest, notFound } from '../lib/errors.js';
import { rateLimit } from '../lib/ratelimit.js';
import { body, decodeCursor, encodeCursor, query, toCsv } from '../lib/validate.js';
import { requirePerm } from '../middleware/auth.js';
import { analysisFor, getVisibleProject, listVisibleProjects, loadProjectData, settingsOf } from '../services/metrics.js';

export const dataRouter = Router({ mergeParams: true });
const rangeSchema = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });

function summaryRow(p: Awaited<ReturnType<typeof listVisibleProjects>>[number], a: Awaited<ReturnType<typeof analysisFor>>) {
  return {
    id: p.id,
    key: p.key,
    name: p.name,
    team: p.team_id ? { id: p.team_id, name: p.team_name } : null,
    lastSyncedAt: p.last_synced_at,
    health: a.health.score,
    level: a.health.level,
    backlog: a.backlog.score,
    openIssues: a.backlog.openIssues,
    velocity: a.velocity.average,
    unit: a.velocity.unit,
    predictability: a.velocity.predictability,
    sprint: a.activeSprint ? { name: a.activeSprint.sprint.name, completionPct: a.activeSprint.completionPct, onTrack: a.activeSprint.onTrack, scopeChangePct: a.activeSprint.scopeChangePct, daysLeft: a.activeSprint.daysLeft } : null,
    cycleP85: a.flow.cycleTime.p85,
    throughputWeek: a.flow.avgThroughputPerWeek,
    agingAtRisk: a.flow.aging.filter((x) => x.risk === 'at_risk').length,
    openBugs: a.bugs.openBugs,
    topInsight: a.insights[0] ?? null,
  };
}

// ---------- Portfolio: every project the caller can see, side by side ----------
dataRouter.get('/portfolio', requirePerm('metrics:read'), async (req, res) => {
  const range = query(req, rangeSchema);
  const projects = await listVisibleProjects(req);
  const rows = await Promise.all(projects.map(async (p) => summaryRow(p, await analysisFor(p, range))));
  const ids = projects.map((p) => p.id);
  const { rows: trend } = ids.length
    ? await getDb().query('SELECT project_id, day::text AS day, health_score, backlog_score FROM metric_snapshots WHERE project_id = ANY($1::uuid[]) AND day >= current_date - 30 ORDER BY day', [ids])
    : { rows: [] as any[] };
  const teams = new Map<string, { id: string | null; name: string; projects: number; health: number[]; openBugs: number; agingAtRisk: number }>();
  for (const r of rows) {
    const k = r.team?.id ?? 'none';
    const t = teams.get(k) ?? { id: r.team?.id ?? null, name: r.team?.name ?? 'No team', projects: 0, health: [], openBugs: 0, agingAtRisk: 0 };
    t.projects++;
    t.health.push(r.health);
    t.openBugs += r.openBugs;
    t.agingAtRisk += r.agingAtRisk;
    teams.set(k, t);
  }
  const avg = (xs: number[]) => (xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length) : 0);
  res.json({
    projects: rows,
    teams: [...teams.values()].map((t) => ({ ...t, health: avg(t.health) })),
    totals: {
      projects: rows.length,
      avgHealth: avg(rows.map((r) => r.health)),
      atRisk: rows.filter((r) => r.level === 'at_risk').length,
      openBugs: rows.reduce((a, r) => a + r.openBugs, 0),
      agingAtRisk: rows.reduce((a, r) => a + r.agingAtRisk, 0),
      sprintsBehind: rows.filter((r) => r.sprint?.onTrack === false).length,
    },
    trend: trend.map((t) => ({ projectId: t.project_id, day: t.day, health: t.health_score, backlog: t.backlog_score })),
    insights: rows.flatMap((r) => (r.topInsight && r.topInsight.severity !== 'info' ? [{ ...r.topInsight, projectId: r.id, projectKey: r.key }] : [])).slice(0, 8),
  });
});

dataRouter.get('/projects', requirePerm('projects:read'), async (req, res) => {
  const projects = await listVisibleProjects(req);
  res.json(await Promise.all(projects.map(async (p) => summaryRow(p, await analysisFor(p)))));
});

dataRouter.get('/projects/:projectId', requirePerm('projects:read'), async (req, res) => {
  const p = await getVisibleProject(req, String(req.params.projectId));
  res.json({ id: p.id, key: p.key, name: p.name, team: p.team_id ? { id: p.team_id, name: p.team_name } : null, settings: settingsOf(p), lastSyncedAt: p.last_synced_at, dataVersion: p.data_version });
});

dataRouter.patch('/projects/:projectId', requirePerm('projects:manage'), async (req, res) => {
  const p = await getVisibleProject(req, String(req.params.projectId));
  const input = body(
    req,
    z.object({
      teamId: z.string().uuid().nullable().optional(),
      settings: z.object({ waitStatuses: z.array(z.string().trim().min(1).max(60)).max(30).optional(), wipLimitPerPerson: z.number().int().min(1).max(50).optional(), healthyScore: z.number().int().min(1).max(100).optional(), staleAfterDays: z.number().int().min(1).max(365).optional(), maxStoryPoints: z.number().min(1).max(100).optional() }).optional(),
    }),
  );
  if (input.teamId) {
    const t = await getDb().query('SELECT 1 FROM teams WHERE org_id = $1 AND id = $2', [req.org!.orgId, input.teamId]);
    if (!t.rows.length) throw badRequest('Unknown team');
  }
  // Settings change the analysis, so bump data_version to refresh caches
  await getDb().query(
    `UPDATE projects SET team_id = CASE WHEN $3 THEN $2::uuid ELSE team_id END, settings = settings || $4::jsonb, data_version = data_version + 1 WHERE id = $1`,
    [p.id, input.teamId ?? null, input.teamId !== undefined, input.settings ?? {}],
  );
  await audit(req, { orgId: req.org!.orgId, action: 'project.updated', targetType: 'project', targetId: p.id, metadata: input });
  res.status(204).end();
});

dataRouter.get('/projects/:projectId/overview', requirePerm('metrics:read'), async (req, res) => {
  const p = await getVisibleProject(req, String(req.params.projectId));
  const a = await analysisFor(p, query(req, rangeSchema));
  res.json({
    project: { id: p.id, key: p.key, name: p.name, team: p.team_name, lastSyncedAt: p.last_synced_at },
    range: a.range,
    health: a.health,
    insights: a.insights,
    backlog: { ...a.backlog, worst: a.backlog.worst.slice(0, 10) },
    activeSprint: a.activeSprint,
    velocity: a.velocity,
    bugs: a.bugs,
    workload: a.workload,
    allocation: a.allocation,
    flow: { cycleTime: a.flow.cycleTime, leadTime: a.flow.leadTime, throughputPerWeek: a.flow.throughputPerWeek, avgThroughputPerWeek: a.flow.avgThroughputPerWeek, avgWip: a.flow.avgWip, flowEfficiencyPct: a.flow.flowEfficiencyPct, bottleneck: a.flow.bottleneck, agingCount: a.flow.aging.length, agingAtRisk: a.flow.aging.filter((x) => x.risk === 'at_risk').length },
  });
});

dataRouter.get('/projects/:projectId/flow', requirePerm('metrics:read'), async (req, res) => {
  const p = await getVisibleProject(req, String(req.params.projectId));
  res.json((await analysisFor(p, query(req, rangeSchema))).flow);
});

dataRouter.get('/projects/:projectId/backlog', requirePerm('metrics:read'), async (req, res) => {
  const p = await getVisibleProject(req, String(req.params.projectId));
  const a = await analysisFor(p);
  res.json({ ...a.backlog, rules: Object.values(HEALTH_RULES) });
});

dataRouter.get('/projects/:projectId/trend', requirePerm('metrics:read'), async (req, res) => {
  const p = await getVisibleProject(req, String(req.params.projectId));
  const { days } = query(req, z.object({ days: z.coerce.number().int().min(7).max(365).default(30) }));
  const { rows } = await getDb().query('SELECT day::text AS day, health_score AS health, backlog_score AS backlog, metrics FROM metric_snapshots WHERE project_id = $1 AND day >= current_date - $2::int ORDER BY day', [p.id, days]);
  res.json(rows);
});

dataRouter.get('/projects/:projectId/sprints', requirePerm('metrics:read'), async (req, res) => {
  const p = await getVisibleProject(req, String(req.params.projectId));
  const { issues, sprints } = await loadProjectData(p);
  const rank = { active: 0, future: 1, closed: 2 } as Record<string, number>;
  res.json({ sprints: [...sprints].sort((a, b) => (rank[a.state] ?? 3) - (rank[b.state] ?? 3) || (b.startDate ?? '').localeCompare(a.startDate ?? '') || b.id - a.id), velocity: velocity(sprints, issues) });
});

dataRouter.get('/projects/:projectId/sprints/:sprintId', requirePerm('metrics:read'), async (req, res) => {
  const p = await getVisibleProject(req, String(req.params.projectId));
  const { issues, sprints } = await loadProjectData(p);
  const sprint = sprints.find((s) => s.id === Number(req.params.sprintId));
  if (!sprint) throw notFound('Sprint');
  const report = sprintReport(sprint, issues);
  if (!report) return res.json({ sprint, report: null, issues: issues.filter((i) => i.currentSprintId === sprint.id).map((i) => ({ key: i.key, summary: i.summary, status: i.status, statusCategory: i.statusCategory, assignee: i.assignee?.name ?? null, storyPoints: i.storyPoints })) });
  // Members = in the sprint at its end (now, for an active sprint) plus the ones removed from its committed scope.
  // Issues that went in and out again within the first minute were never really part of it (matches Jira's list).
  const endAt = sprint.state === 'active' ? Date.now() : Date.parse(sprint.completeDate ?? sprint.endDate ?? new Date().toISOString());
  const removed = new Set(report.removedKeys);
  const inSprint = issues.filter((i) => inSprintAt(i, sprint.id, endAt) || removed.has(i.key));
  res.json({
    sprint,
    report,
    issues: inSprint.map((i) => ({
      key: i.key, summary: i.summary, status: i.status, statusCategory: i.statusCategory, type: i.type, assignee: i.assignee?.name ?? null, storyPoints: i.storyPoints,
      tag: report.addedKeys.includes(i.key) ? 'added' : removed.has(i.key) ? 'removed' : sprint.state === 'closed' && report.carriedOverKeys.includes(i.key) ? 'carried_over' : null,
    })),
  });
});

dataRouter.post('/projects/:projectId/forecast', requirePerm('forecast:run'), rateLimit({ name: 'forecast', limit: 30, windowSec: 60 }), async (req, res) => {
  const p = await getVisibleProject(req, String(req.params.projectId));
  const input = body(
    req,
    z.discriminatedUnion('mode', [
      z.object({ mode: z.literal('when'), items: z.number().int().min(1).max(100_000).optional(), historyDays: z.number().int().min(14).max(365).default(90), skipWeekends: z.boolean().default(true), runs: z.number().int().min(1000).max(50_000).default(10_000) }),
      z.object({ mode: z.literal('how_many'), targetDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), historyDays: z.number().int().min(14).max(365).default(90), skipWeekends: z.boolean().default(true), runs: z.number().int().min(1000).max(50_000).default(10_000) }),
    ]),
  );
  const { issues } = await loadProjectData(p);
  const today = dayKey(Date.now());
  const from = dayKey(Date.now() - input.historyDays * DAY_MS);
  const samples = workingSamples(dailyThroughput(issues, from, today), from, input.skipWeekends);
  const remaining = issues.filter((i) => i.statusCategory !== 'done' && i.type.toLowerCase() !== 'epic').length;
  const meta = { historyDays: input.historyDays, sampleDays: samples.length, completedInHistory: samples.reduce((a, b) => a + b, 0), remainingItems: remaining };
  if (input.mode === 'when') {
    return res.json({ ...forecastWhen(samples, { today, items: input.items ?? remaining, runs: input.runs, skipWeekends: input.skipWeekends }), ...meta });
  }
  if (input.targetDate <= today) throw badRequest('Pick a date in the future');
  res.json({ ...forecastHowMany(samples, { today, targetDate: input.targetDate, runs: input.runs, skipWeekends: input.skipWeekends }), ...meta });
});

// ---------- Issues grid: filter, search, sort, keyset pagination ----------
const issueQuery = z.object({
  status: z.enum(['todo', 'in_progress', 'done']).optional(),
  type: z.string().max(40).optional(),
  assignee: z.string().max(120).optional(),
  problem: z.string().refine((p) => p in HEALTH_RULES, 'Unknown health problem').optional(),
  sprint: z.string().regex(/^(current|backlog|\d+)$/).optional(),
  epic: z.string().max(40).optional(),
  q: z.string().trim().max(120).optional(),
  sort: z.enum(['updated', 'health', 'created', 'key']).default('updated'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(500).optional(),
});

function issueFilters(projectId: string, f: z.infer<typeof issueQuery>) {
  const where = ['i.project_id = $1'];
  const params: unknown[] = [projectId];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replace('?', `$${params.length}`));
  };
  if (f.status) add('i.status_category = ?', f.status);
  if (f.type) add('i.issue_type = ?', f.type);
  if (f.assignee) f.assignee === 'unassigned' ? where.push('i.assignee_name IS NULL') : add('i.assignee_name = ?', f.assignee);
  if (f.problem) add('? = ANY(i.problems)', f.problem);
  if (f.epic) add('i.epic_key = ?', f.epic);
  if (f.sprint === 'current') where.push('i.current_sprint_id IS NOT NULL');
  else if (f.sprint === 'backlog') where.push("i.current_sprint_id IS NULL AND i.status_category <> 'done'");
  else if (f.sprint) add('i.current_sprint_id = ?', Number(f.sprint));
  if (f.q) {
    params.push(`%${f.q.replace(/[\\%_]/g, (m) => '\\' + m)}%`); // escape LIKE wildcards
    where.push(`(i.key ILIKE $${params.length} OR i.summary ILIKE $${params.length})`);
  }
  return { where, params };
}

const SORTS = {
  updated: { col: 'i.updated_at', dir: 'DESC' },
  created: { col: 'i.created_at', dir: 'DESC' },
  health: { col: 'i.health_score', dir: 'ASC' },
  key: { col: 'i.key', dir: 'ASC' },
} as const;

dataRouter.get('/projects/:projectId/issues', requirePerm('issues:read'), async (req, res) => {
  const p = await getVisibleProject(req, String(req.params.projectId));
  const f = query(req, issueQuery);
  const { where, params } = issueFilters(p.id, f);
  const s = SORTS[f.sort];
  const cur = decodeCursor<[unknown, string]>(f.cursor);
  if (cur) {
    params.push(cur[0], cur[1]);
    where.push(`(${s.col}, i.id) ${s.dir === 'DESC' ? '<' : '>'} ($${params.length - 1}, $${params.length}::uuid)`);
  }
  params.push(f.limit + 1);
  const { rows } = await getDb().query(
    `SELECT i.id, i.key, i.summary, i.issue_type AS type, i.status, i.status_category, i.priority, i.assignee_name AS assignee, i.epic_key, i.story_points,
            i.current_sprint_id, i.health_score, i.problems, i.created_at, i.updated_at, i.resolved_at
       FROM issues i WHERE ${where.join(' AND ')} ORDER BY ${s.col} ${s.dir}, i.id ${s.dir} LIMIT $${params.length}`,
    params,
  );
  const more = rows.length > f.limit;
  const page = rows.slice(0, f.limit);
  const last = page[page.length - 1];
  const sortValue = (r: any) => (f.sort === 'updated' ? r.updated_at : f.sort === 'created' ? r.created_at : f.sort === 'health' ? r.health_score : r.key);
  const { rows: countRows } = await getDb().query(`SELECT count(*)::int AS n FROM issues i WHERE ${issueFilters(p.id, f).where.join(' AND ')}`, issueFilters(p.id, f).params);
  res.json({ items: page, total: countRows[0].n, nextCursor: more && last ? encodeCursor([sortValue(last), last.id]) : null });
});

dataRouter.get('/projects/:projectId/issues.csv', requirePerm('exports:create'), rateLimit({ name: 'export', limit: 10, windowSec: 60 }), async (req, res) => {
  const p = await getVisibleProject(req, String(req.params.projectId));
  const f = query(req, issueQuery.omit({ cursor: true, limit: true }));
  const { where, params } = issueFilters(p.id, { ...f, limit: 0 } as any);
  const { rows } = await getDb().query(
    `SELECT i.key, i.summary, i.issue_type AS type, i.status, i.priority, i.assignee_name AS assignee, i.epic_key AS epic, i.story_points, i.health_score, i.problems, i.created_at, i.updated_at, i.resolved_at
       FROM issues i WHERE ${where.join(' AND ')} ORDER BY i.key LIMIT 50000`,
    params,
  );
  await audit(req, { orgId: req.org!.orgId, action: 'export.issues', targetType: 'project', targetId: p.id, metadata: { rows: rows.length, filters: f } });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${p.key}-issues-${dayKey(Date.now())}.csv"`);
  res.send('\uFEFF' + toCsv(rows, ['key', 'summary', 'type', 'status', 'priority', 'assignee', 'epic', 'story_points', 'health_score', 'problems', 'created_at', 'updated_at', 'resolved_at']));
});

dataRouter.get('/projects/:projectId/issues/:key', requirePerm('issues:read'), async (req, res) => {
  const p = await getVisibleProject(req, String(req.params.projectId));
  const { rows } = await getDb().query('SELECT data FROM issues WHERE project_id = $1 AND key = $2', [p.id, String(req.params.key).toUpperCase()]);
  if (!rows[0]) throw notFound('Issue');
  const issue = rows[0].data;
  const { sprints } = await loadProjectData(p);
  const health = ticketHealth(issue, { settings: settingsOf(p), sprintsById: new Map(sprints.map((s) => [s.id, s])) });
  res.json({ issue, health: { ...health, problems: health.problems.map((id: HealthRuleId) => HEALTH_RULES[id]) } });
});
