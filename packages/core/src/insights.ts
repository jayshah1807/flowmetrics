// Workload, bugs, investment allocation, an overall explainable health score,
// and plain-English insights generated from the numbers (no AI needed).
import type { Issue, ProjectSettings } from './types.js';
import { DEFAULT_PROJECT_SETTINGS } from './types.js';
import { DAY_MS, dayKey, mean, percentile, round } from './stats.js';
import { doneAt } from './sprint.js';
import type { BacklogHealth } from './health.js';
import type { FlowReport } from './flow.js';
import type { SprintReport, VelocityReport } from './sprint.js';

export interface WorkloadRow {
  assignee: string;
  inProgress: number;
  openIssues: number;
  openPoints: number;
  doneLast30: number;
  overloaded: boolean;
}

export function workload(issues: Issue[], opts: { now?: string; settings?: ProjectSettings; people?: string[] } = {}): WorkloadRow[] {
  const s = opts.settings ?? DEFAULT_PROJECT_SETTINGS;
  const now = Date.parse(opts.now ?? new Date().toISOString());
  const rows = new Map<string, WorkloadRow>();
  const row = (name: string) => {
    let r = rows.get(name);
    if (!r) {
      r = { assignee: name, inProgress: 0, openIssues: 0, openPoints: 0, doneLast30: 0, overloaded: false };
      rows.set(name, r);
    }
    return r;
  };
  for (const p of opts.people ?? []) row(p); // include people with nothing assigned (like a LEFT JOIN)
  for (const i of issues) {
    if (i.type.toLowerCase() === 'epic') continue;
    const name = i.assignee?.name ?? 'Unassigned';
    const r = row(name);
    if (i.statusCategory === 'in_progress') r.inProgress++;
    if (i.statusCategory !== 'done') {
      r.openIssues++;
      r.openPoints += i.storyPoints ?? 0;
    } else {
      const d = doneAt(i);
      if (d && now - Date.parse(d) <= 30 * DAY_MS) r.doneLast30++;
    }
  }
  for (const r of rows.values()) r.overloaded = r.assignee !== 'Unassigned' && r.inProgress > s.wipLimitPerPerson;
  return [...rows.values()].sort((a, b) => b.openPoints - a.openPoints || b.openIssues - a.openIssues);
}

export interface BugReport {
  openBugs: number;
  openByPriority: { priority: string; count: number }[];
  createdInRange: number;
  resolvedInRange: number;
  mttrDays: number; // mean time to resolve bugs resolved in range
  p85ResolveDays: number;
  bugShareOfDonePct: number; // % of done work that was bugs
}

export function bugReport(issues: Issue[], opts: { from: string; to: string }): BugReport {
  const f = Date.parse(dayKey(opts.from));
  const t = Date.parse(dayKey(opts.to)) + DAY_MS - 1;
  const inRange = (iso: string | null) => !!iso && Date.parse(iso) >= f && Date.parse(iso) <= t;
  const bugs = issues.filter((i) => i.type.toLowerCase() === 'bug');
  const open = bugs.filter((b) => b.statusCategory !== 'done');
  const pri = new Map<string, number>();
  for (const b of open) pri.set(b.priority, (pri.get(b.priority) ?? 0) + 1);
  const resolved = bugs.filter((b) => inRange(doneAt(b)));
  const resolveDays = resolved.map((b) => Math.max(0, (Date.parse(doneAt(b)!) - Date.parse(b.createdAt)) / DAY_MS));
  const doneAll = issues.filter((i) => i.type.toLowerCase() !== 'epic' && inRange(doneAt(i)));
  const order = ['Highest', 'High', 'Medium', 'Low', 'Lowest'];
  return {
    openBugs: open.length,
    openByPriority: [...pri.entries()].map(([priority, count]) => ({ priority, count })).sort((a, b) => order.indexOf(a.priority) - order.indexOf(b.priority)),
    createdInRange: bugs.filter((b) => inRange(b.createdAt)).length,
    resolvedInRange: resolved.length,
    mttrDays: round(mean(resolveDays)),
    p85ResolveDays: round(percentile(resolveDays, 85)),
    bugShareOfDonePct: doneAll.length ? round((resolved.length / doneAll.length) * 100) : 0,
  };
}

/** Where did the effort go? Share of completed work by issue type and by epic. */
export function allocation(issues: Issue[], opts: { from: string; to: string }) {
  const f = Date.parse(dayKey(opts.from));
  const t = Date.parse(dayKey(opts.to)) + DAY_MS - 1;
  const done = issues.filter((i) => {
    const d = doneAt(i);
    return i.type.toLowerCase() !== 'epic' && d && Date.parse(d) >= f && Date.parse(d) <= t;
  });
  const weight = (i: Issue) => i.storyPoints ?? 1;
  const total = done.reduce((a, i) => a + weight(i), 0) || 1;
  const by = (key: (i: Issue) => string) => {
    const m = new Map<string, number>();
    for (const i of done) m.set(key(i), (m.get(key(i)) ?? 0) + weight(i));
    return [...m.entries()].map(([name, value]) => ({ name, value: round(value), pct: round((value / total) * 100) })).sort((a, b) => b.value - a.value);
  };
  return { byType: by((i) => i.type), byEpic: by((i) => i.epicKey ?? 'No epic') };
}

export interface HealthScore {
  score: number;
  level: 'healthy' | 'watch' | 'at_risk';
  components: { name: string; score: number | null; weight: number; detail: string }[]; // null = not enough data, left out of the score
}

/** One explainable number per project. Each part is shown so nobody has to trust a black box. */
export function overallHealth(input: {
  backlog: BacklogHealth;
  velocity: VelocityReport;
  activeSprint: SprintReport | null;
  flow: FlowReport;
  bugs: BugReport;
  settings?: ProjectSettings;
}): HealthScore {
  const s = input.settings ?? DEFAULT_PROJECT_SETTINGS;
  const atRisk = input.flow.aging.filter((a) => a.risk === 'at_risk').length;
  const agingScore = input.flow.aging.length ? Math.round((1 - atRisk / input.flow.aging.length) * 100) : 100;
  const sprintScore = input.activeSprint ? (input.activeSprint.onTrack === null ? 75 : input.activeSprint.onTrack ? 90 : 55) - Math.min(30, input.activeSprint.scopeChangePct / 2) : input.velocity.sprints.length ? mean(input.velocity.sprints.map((x) => x.sayDoPct)) : 70;
  const bugScore = Math.max(0, 100 - input.bugs.openBugs * 2 - Math.max(0, input.bugs.mttrDays - 7) * 2);
  const components = [
    { name: 'Backlog readiness', score: input.backlog.score, weight: 0.3, detail: `${input.backlog.readyPct}% of open issues are fully ready` },
    { name: 'Sprint delivery', score: Math.round(Math.max(0, Math.min(100, sprintScore))), weight: 0.25, detail: input.activeSprint ? `Active sprint ${input.activeSprint.onTrack === null ? 'just started' : input.activeSprint.onTrack ? 'is on track' : 'is behind'}, ${input.activeSprint.scopeChangePct}% scope change` : `Average say/do ${Math.round(sprintScore)}%` },
    { name: 'Predictability', score: input.velocity.predictability, weight: 0.15, detail: input.velocity.predictability === null ? 'Needs at least 2 finished sprints' : `Velocity ${input.velocity.average} ${input.velocity.unit}/sprint, ±${input.velocity.stdDev}` },
    { name: 'Flow', score: agingScore, weight: 0.15, detail: `${atRisk} in-progress items older than the 85th percentile cycle time` },
    { name: 'Quality', score: Math.round(bugScore), weight: 0.15, detail: `${input.bugs.openBugs} open bugs, ${input.bugs.mttrDays} days to fix on average` },
  ];
  // Parts without enough data are left out and the other weights are scaled up, instead of guessing a number
  const known = components.filter((c) => c.score !== null);
  const totalWeight = known.reduce((a, c) => a + c.weight, 0) || 1;
  const score = Math.round(known.reduce((a, c) => a + (c.score as number) * c.weight, 0) / totalWeight);
  const level = score >= s.healthyScore ? 'healthy' : score >= 50 ? 'watch' : 'at_risk';
  return { score, level, components };
}

export interface Insight {
  severity: 'info' | 'warning' | 'critical';
  title: string;
  detail: string;
}

export function generateInsights(input: {
  backlog: BacklogHealth;
  velocity: VelocityReport;
  activeSprint: SprintReport | null;
  flow: FlowReport;
  bugs: BugReport;
  workload: WorkloadRow[];
}): Insight[] {
  const out: Insight[] = [];
  const { backlog, velocity, activeSprint, flow, bugs } = input;
  if (activeSprint && activeSprint.onTrack === false) {
    out.push({ severity: 'critical', title: `${activeSprint.sprint.name} is behind`, detail: `${activeSprint.burndown.at(-1)?.remaining ?? 0} ${activeSprint.unit} remain with ${activeSprint.daysLeft} days left. Consider descoping or swarming on the oldest items.` });
  }
  if (activeSprint && activeSprint.scopeChangePct >= 20) {
    out.push({ severity: 'warning', title: 'High scope change this sprint', detail: `${activeSprint.scopeChangePct}% of the committed scope changed after the sprint started (${activeSprint.addedKeys.length} added, ${activeSprint.removedKeys.length} removed).` });
  }
  const topRule = backlog.byRule[0];
  if (topRule && topRule.pct >= 25) {
    out.push({ severity: 'warning', title: `${topRule.pct}% of the backlog: ${topRule.label.toLowerCase()}`, detail: `${topRule.count} open issues have this problem. Fixing it lifts the backlog score the most.` });
  }
  const atRisk = flow.aging.filter((a) => a.risk === 'at_risk');
  if (atRisk.length) {
    out.push({ severity: atRisk.length >= 5 ? 'critical' : 'warning', title: atRisk.length === 1 ? '1 item is aging' : `${atRisk.length} items are aging`, detail: `In progress longer than 85% of past work (${flow.cycleTime.p85} days). Oldest: ${atRisk.slice(0, 3).map((a) => a.key).join(', ')}.` });
  }
  if (flow.bottleneck && flow.timeInStatus[0]?.isWait) {
    out.push({ severity: 'warning', title: `Bottleneck: "${flow.bottleneck}"`, detail: `Work waits here ${flow.timeInStatus[0].avgDays} days on average. Flow efficiency is ${flow.flowEfficiencyPct}%.` });
  }
  if (velocity.trend === 'down') out.push({ severity: 'warning', title: 'Velocity is trending down', detail: `Recent sprints delivered less than earlier ones (average ${velocity.average} ${velocity.unit}).` });
  if (velocity.trend === 'up') out.push({ severity: 'info', title: 'Velocity is trending up', detail: `Recent sprints are delivering more (average ${velocity.average} ${velocity.unit}).` });
  const overloaded = input.workload.filter((w) => w.overloaded);
  if (overloaded.length) out.push({ severity: 'warning', title: overloaded.length === 1 ? '1 person over their WIP limit' : `${overloaded.length} people over their WIP limit`, detail: overloaded.map((w) => `${w.assignee} (${w.inProgress} in progress)`).join(', ') });
  if (bugs.openBugs > 0 && bugs.bugShareOfDonePct >= 40) out.push({ severity: 'warning', title: 'Bugs are eating capacity', detail: `${bugs.bugShareOfDonePct}% of completed work was bug fixing.` });
  if (out.length === 0) out.push({ severity: 'info', title: 'Looking healthy', detail: 'No significant risks detected in this period.' });
  const rank = { critical: 0, warning: 1, info: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity]);
}
