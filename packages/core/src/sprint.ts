// Sprint Health: commitment, scope change, completion, burndown and velocity.
import type { Issue, Sprint } from './types.js';
import { DAY_MS, dayKey, eachDay, mean, round, stdDev } from './stats.js';

export type Unit = 'points' | 'issues';

/** When did an issue reach "done"? Uses the last move into done (re-opened work counts again). */
export function doneAt(issue: Issue): string | null {
  if (issue.statusCategory !== 'done') return null;
  for (let i = issue.transitions.length - 1; i >= 0; i--) {
    const t = issue.transitions[i];
    if (t.toCategory === 'done') return t.at;
  }
  return issue.resolvedAt ?? issue.updatedAt;
}

/** Was the issue in `sprintId` at time `at`? Falls back to sprintIds when Jira gave no history. */
export function inSprintAt(issue: Issue, sprintId: number, at: number): boolean {
  const changes = issue.sprintChanges.filter((c) => c.sprintId === sprintId);
  if (changes.length === 0) {
    return issue.sprintIds.includes(sprintId) && Date.parse(issue.createdAt) <= at;
  }
  let inside = false;
  for (const c of changes) {
    if (Date.parse(c.at) > at) break;
    inside = c.change === 'added';
  }
  return inside;
}

function weightOf(issue: Issue, unit: Unit): number {
  return unit === 'points' ? issue.storyPoints ?? 0 : 1;
}

/** Use points if most issues are estimated, otherwise count issues. */
export function chooseUnit(issues: Issue[]): Unit {
  const work = issues.filter((i) => i.type.toLowerCase() !== 'epic' && !i.type.toLowerCase().includes('sub'));
  if (work.length === 0) return 'issues';
  const estimated = work.filter((i) => i.storyPoints !== null).length;
  return estimated / work.length >= 0.5 ? 'points' : 'issues';
}

export interface SprintReport {
  sprint: Sprint;
  unit: Unit;
  committed: number; // in the sprint when it started
  added: number; // added after start
  removed: number; // removed after start
  completed: number;
  carriedOver: number; // still open at the end
  completionPct: number; // completed / (committed + added - removed)
  sayDoPct: number; // completed committed work / committed
  scopeChangePct: number; // (added + removed) / committed
  addedKeys: string[];
  removedKeys: string[];
  carriedOverKeys: string[];
  burndown: { day: string; remaining: number; ideal: number; scope: number }[];
  daysLeft: number | null;
  onTrack: boolean | null; // for active sprints: is remaining work ≤ ideal?
}

export function sprintReport(sprint: Sprint, allIssues: Issue[], opts: { now?: string; unit?: Unit } = {}): SprintReport | null {
  if (!sprint.startDate) return null; // future sprint: nothing to report yet
  const now = Date.parse(opts.now ?? new Date().toISOString());
  const start = Date.parse(sprint.startDate);
  const plannedEnd = sprint.endDate ? Date.parse(sprint.endDate) : start + 14 * DAY_MS;
  // Active sprints are measured up to now; closed ones up to when they were completed
  const endForState = sprint.state === 'active' ? now : sprint.completeDate ? Date.parse(sprint.completeDate) : plannedEnd;

  const touched = allIssues.filter((i) => i.sprintIds.includes(sprint.id) || i.sprintChanges.some((c) => c.sprintId === sprint.id));
  const unit = opts.unit ?? chooseUnit(touched);
  const w = (i: Issue) => weightOf(i, unit);

  const atStart = touched.filter((i) => inSprintAt(i, sprint.id, start + 60_000)); // 1 min grace for bulk moves at start
  const atEnd = touched.filter((i) => inSprintAt(i, sprint.id, endForState));
  const startKeys = new Set(atStart.map((i) => i.key));
  const endKeys = new Set(atEnd.map((i) => i.key));

  const addedIssues = touched.filter((i) => !startKeys.has(i.key) && i.sprintChanges.some((c) => c.sprintId === sprint.id && c.change === 'added' && Date.parse(c.at) > start && Date.parse(c.at) <= endForState));
  const removedIssues = atStart.filter((i) => !endKeys.has(i.key));

  const isDoneBy = (i: Issue, t: number) => {
    const d = doneAt(i);
    return d !== null && Date.parse(d) <= t;
  };
  const completedIssues = atEnd.filter((i) => isDoneBy(i, endForState));
  const carried = atEnd.filter((i) => !isDoneBy(i, endForState));

  const committed = atStart.reduce((a, i) => a + w(i), 0);
  const added = addedIssues.reduce((a, i) => a + w(i), 0);
  const removed = removedIssues.reduce((a, i) => a + w(i), 0);
  const completed = completedIssues.reduce((a, i) => a + w(i), 0);
  const carriedOver = carried.reduce((a, i) => a + w(i), 0);
  const committedDone = completedIssues.filter((i) => startKeys.has(i.key)).reduce((a, i) => a + w(i), 0);
  const finalScope = committed + added - removed;

  // Burndown: remaining work at the end of each day, plus the ideal straight line
  const lastDay = sprint.state === 'active' ? Math.min(now, plannedEnd) : endForState;
  const days = eachDay(new Date(start).toISOString(), new Date(Math.max(lastDay, start)).toISOString(), 120);
  const totalDays = Math.max(1, Math.round((plannedEnd - start) / DAY_MS));
  const burndown = days.map((day, idx) => {
    const t = Math.min(Date.parse(day) + DAY_MS - 1, endForState);
    const inScope = touched.filter((i) => inSprintAt(i, sprint.id, t));
    const scope = inScope.reduce((a, i) => a + w(i), 0);
    const remaining = inScope.filter((i) => !isDoneBy(i, t)).reduce((a, i) => a + w(i), 0);
    const ideal = Math.max(0, committed - (committed / totalDays) * idx);
    return { day, remaining: round(remaining), ideal: round(ideal), scope: round(scope) };
  });

  const daysLeft = sprint.state === 'active' ? Math.max(0, Math.ceil((plannedEnd - now) / DAY_MS)) : null;
  const lastPoint = burndown[burndown.length - 1];
  // On track = remaining work is within 15% of the commitment above the ideal line
  // (teams rarely finish anything on day 1, so a small buffer avoids false alarms)
  const elapsed = (Math.min(now, plannedEnd) - start) / Math.max(1, plannedEnd - start);
  // Too early to tell in the first quarter of a sprint → null ("not enough data yet")
  const onTrack = sprint.state === 'active' && lastPoint && elapsed >= 0.25 ? lastPoint.remaining <= lastPoint.ideal + Math.max(1, committed * 0.15) : null;

  return {
    sprint,
    unit,
    committed: round(committed),
    added: round(added),
    removed: round(removed),
    completed: round(completed),
    carriedOver: round(carriedOver),
    completionPct: finalScope > 0 ? round((completed / finalScope) * 100) : 0,
    sayDoPct: committed > 0 ? round((committedDone / committed) * 100) : 0,
    scopeChangePct: committed > 0 ? round(((added + removed) / committed) * 100) : 0,
    addedKeys: addedIssues.map((i) => i.key),
    removedKeys: removedIssues.map((i) => i.key),
    carriedOverKeys: carried.map((i) => i.key),
    burndown,
    daysLeft,
    onTrack,
  };
}

export interface VelocityReport {
  unit: Unit;
  sprints: { id: number; name: string; committed: number; completed: number; sayDoPct: number }[];
  average: number;
  stdDev: number;
  /** 0-100: how steady delivery is. 100 = every sprint delivers the same amount. */
  predictability: number | null; // null until there are 2+ finished sprints
  trend: 'up' | 'down' | 'flat';
}

export function velocity(sprints: Sprint[], issues: Issue[], opts: { now?: string; last?: number } = {}): VelocityReport {
  const closed = sprints
    .filter((s) => s.state === 'closed' && s.startDate)
    .sort((a, b) => Date.parse(a.startDate!) - Date.parse(b.startDate!))
    .slice(-(opts.last ?? 8));
  const unit = chooseUnit(issues);
  const reports = closed.map((s) => sprintReport(s, issues, { now: opts.now, unit })).filter((r): r is SprintReport => r !== null);
  const rows = reports.map((r) => ({ id: r.sprint.id, name: r.sprint.name, committed: r.committed, completed: r.completed, sayDoPct: r.sayDoPct }));
  const done = rows.map((r) => r.completed);
  const avg = mean(done);
  const sd = stdDev(done);
  const cv = avg > 0 ? sd / avg : 1;
  const half = Math.floor(done.length / 2);
  const firstHalf = mean(done.slice(0, half));
  const secondHalf = mean(done.slice(half));
  const trend = done.length < 4 ? 'flat' : secondHalf > firstHalf * 1.1 ? 'up' : secondHalf < firstHalf * 0.9 ? 'down' : 'flat';
  return { unit, sprints: rows, average: round(avg), stdDev: round(sd), predictability: done.length >= 2 ? Math.round(Math.max(0, 1 - cv) * 100) : null, trend };
}

export { dayKey };
