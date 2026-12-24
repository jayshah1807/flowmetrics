// One call that computes every metric for a project. The API caches the result.
import type { Issue, ProjectSettings, Sprint } from './types.js';
import { DEFAULT_PROJECT_SETTINGS } from './types.js';
import { DAY_MS, dayKey } from './stats.js';
import { backlogHealth } from './health.js';
import { sprintReport, velocity } from './sprint.js';
import { flowReport } from './flow.js';
import { allocation, bugReport, generateInsights, overallHealth, workload } from './insights.js';

export interface AnalyzeOptions {
  from?: string;
  to?: string;
  now?: string;
  settings?: Partial<ProjectSettings>;
  people?: string[];
}

export function resolveRange(opts: { from?: string; to?: string; now?: string }, defaultDays = 90) {
  const now = opts.now ?? new Date().toISOString();
  let to = opts.to ? dayKey(opts.to) : dayKey(now);
  let from = opts.from ? dayKey(opts.from) : dayKey(Date.parse(to) - defaultDays * DAY_MS);
  if (Date.parse(from) > Date.parse(to)) [from, to] = [to, from]; // swapped dates: fix instead of failing
  // Cap at ~2 years to protect the server from huge ranges
  if (Date.parse(to) - Date.parse(from) > 731 * DAY_MS) from = dayKey(Date.parse(to) - 731 * DAY_MS);
  return { from, to, now };
}

export function analyzeProject(issues: Issue[], sprints: Sprint[], opts: AnalyzeOptions = {}) {
  const { from, to, now } = resolveRange(opts);
  const settings: ProjectSettings = { ...DEFAULT_PROJECT_SETTINGS, ...(opts.settings ?? {}) };
  const active = sprints.find((s) => s.state === 'active') ?? null;
  const activeSprint = active ? sprintReport(active, issues, { now }) : null;
  const backlog = backlogHealth(issues, { now, settings, sprints, worstLimit: 25 });
  const vel = velocity(sprints, issues, { now });
  const flow = flowReport(issues, { from, to, now, settings });
  const bugs = bugReport(issues, { from, to });
  const people = workload(issues, { now, settings, people: opts.people });
  const alloc = allocation(issues, { from, to });
  const health = overallHealth({ backlog, velocity: vel, activeSprint, flow, bugs, settings });
  const insights = generateInsights({ backlog, velocity: vel, activeSprint, flow, bugs, workload: people });
  return { range: { from, to }, settings, health, backlog, velocity: vel, activeSprint, flow, bugs, workload: people, allocation: alloc, insights, issueCount: issues.length };
}

export type ProjectAnalysis = ReturnType<typeof analyzeProject>;

/**
 * "Time travel": rebuild what the project looked like at `asOf` by replaying each
 * issue's changelog. Lets us draw real trend lines from day one of a new connection.
 */
export function issuesAsOf(issues: Issue[], asOf: string): Issue[] {
  const t = Date.parse(asOf);
  const out: Issue[] = [];
  for (const i of issues) {
    if (Date.parse(i.createdAt) > t) continue;
    const transitions = i.transitions.filter((x) => Date.parse(x.at) <= t);
    const sprintChanges = i.sprintChanges.filter((x) => Date.parse(x.at) <= t);
    const last = transitions[transitions.length - 1];
    const firstFrom = i.transitions[0];
    const status = last ? last.to : firstFrom?.from ?? (i.transitions.length ? 'To Do' : i.status);
    const statusCategory = last ? last.toCategory : firstFrom?.fromCategory ?? (i.transitions.length ? 'todo' : i.statusCategory);
    const inSprints = new Set<number>();
    for (const c of sprintChanges) c.change === 'added' ? inSprints.add(c.sprintId) : inSprints.delete(c.sprintId);
    const lastTouch = Math.max(Date.parse(i.createdAt), ...transitions.map((x) => Date.parse(x.at)), ...sprintChanges.map((x) => Date.parse(x.at)));
    out.push({
      ...i,
      status,
      statusCategory,
      transitions,
      sprintChanges,
      resolvedAt: statusCategory === 'done' && last ? last.at : null,
      updatedAt: new Date(Math.min(Date.parse(i.updatedAt), Math.max(lastTouch, Date.parse(i.createdAt)))).toISOString(),
      currentSprintId: sprintChanges.length ? [...inSprints].pop() ?? null : i.currentSprintId,
    });
  }
  return out;
}

export function sprintsAsOf(sprints: Sprint[], asOf: string): Sprint[] {
  const t = Date.parse(asOf);
  return sprints.map((s) => {
    const start = s.startDate ? Date.parse(s.startDate) : Infinity;
    const done = s.completeDate ? Date.parse(s.completeDate) : Infinity;
    const state: Sprint['state'] = start > t ? 'future' : done <= t ? 'closed' : 'active';
    return { ...s, state, startDate: start > t ? null : s.startDate, completeDate: done <= t ? s.completeDate : null };
  });
}
