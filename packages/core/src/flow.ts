// Flow metrics (Kanban / "Actionable Agile" style):
// cycle time, lead time, throughput, WIP, cumulative flow, aging WIP, flow efficiency.
import type { Issue, ProjectSettings, StatusCategory } from './types.js';
import { DEFAULT_PROJECT_SETTINGS } from './types.js';
import { DAY_MS, dayKey, eachDay, mean, percentile, round, weekKey } from './stats.js';
import { doneAt } from './sprint.js';

/** First time work actually started (moved into "in progress"). */
export function startedAt(issue: Issue): string | null {
  const t = issue.transitions.find((x) => x.toCategory === 'in_progress');
  if (t) return t.at;
  // Some teams jump straight to Done: treat that as start = end
  const d = issue.transitions.find((x) => x.toCategory === 'done');
  return d ? d.at : null;
}

export interface CycleItem {
  key: string;
  type: string;
  doneDay: string;
  cycleDays: number; // started → done
  leadDays: number; // created → done
}

/** Completed items in the range, with cycle and lead time. Days are rounded up (same-day = 1). */
export function completedItems(issues: Issue[], from: string, to: string): CycleItem[] {
  const f = Date.parse(dayKey(from));
  const t = Date.parse(dayKey(to)) + DAY_MS - 1;
  const out: CycleItem[] = [];
  for (const i of issues) {
    if (i.type.toLowerCase() === 'epic') continue;
    const d = doneAt(i);
    if (!d) continue;
    const dt = Date.parse(d);
    if (dt < f || dt > t) continue;
    const s = startedAt(i) ?? i.createdAt;
    out.push({
      key: i.key,
      type: i.type,
      doneDay: dayKey(d),
      cycleDays: Math.max(1, Math.ceil((dt - Date.parse(s)) / DAY_MS)),
      leadDays: Math.max(1, Math.ceil((dt - Date.parse(i.createdAt)) / DAY_MS)),
    });
  }
  return out.sort((a, b) => a.doneDay.localeCompare(b.doneDay));
}

export interface Percentiles {
  p50: number;
  p70: number;
  p85: number;
  p95: number;
  avg: number;
}

export function summarize(values: number[]): Percentiles {
  return {
    p50: round(percentile(values, 50)),
    p70: round(percentile(values, 70)),
    p85: round(percentile(values, 85)),
    p95: round(percentile(values, 95)),
    avg: round(mean(values)),
  };
}

/** Category of an issue at a point in time, replaying its transitions. */
export function categoryAt(issue: Issue, at: number): StatusCategory | null {
  if (Date.parse(issue.createdAt) > at) return null; // didn't exist yet
  let cat: StatusCategory = issue.transitions[0]?.fromCategory ?? 'todo';
  for (const t of issue.transitions) {
    if (Date.parse(t.at) > at) break;
    cat = t.toCategory;
  }
  return cat;
}

export function statusAt(issue: Issue, at: number): string | null {
  if (Date.parse(issue.createdAt) > at) return null;
  let st = issue.transitions[0]?.from ?? issue.status;
  for (const t of issue.transitions) {
    if (Date.parse(t.at) > at) break;
    st = t.to;
  }
  return st;
}

export interface FlowReport {
  range: { from: string; to: string };
  cycleTime: Percentiles;
  leadTime: Percentiles;
  throughputPerWeek: { week: string; count: number }[];
  avgThroughputPerWeek: number;
  scatter: CycleItem[];
  cfd: { day: string; todo: number; in_progress: number; done: number }[];
  wip: { day: string; count: number }[];
  avgWip: number;
  aging: { key: string; summary: string; status: string; assignee: string | null; ageDays: number; risk: 'ok' | 'watch' | 'at_risk' }[];
  flowEfficiencyPct: number;
  timeInStatus: { status: string; avgDays: number; isWait: boolean }[];
  bottleneck: string | null;
}

export function flowReport(
  issues: Issue[],
  opts: { from: string; to: string; now?: string; settings?: ProjectSettings },
): FlowReport {
  const settings = opts.settings ?? DEFAULT_PROJECT_SETTINGS;
  const now = Date.parse(opts.now ?? new Date().toISOString());
  const work = issues.filter((i) => i.type.toLowerCase() !== 'epic');
  const done = completedItems(work, opts.from, opts.to);
  const cycle = summarize(done.map((d) => d.cycleDays));
  const lead = summarize(done.map((d) => d.leadDays));

  // Throughput per ISO week (include empty weeks so charts don't lie)
  const weeks = new Map<string, number>();
  for (const day of eachDay(opts.from, opts.to)) weeks.set(weekKey(day), 0);
  for (const d of done) weeks.set(weekKey(d.doneDay), (weeks.get(weekKey(d.doneDay)) ?? 0) + 1);
  const throughputPerWeek = [...weeks.entries()].map(([week, count]) => ({ week, count })).sort((a, b) => a.week.localeCompare(b.week));

  // Cumulative flow + WIP, sampled at the end of each day
  const days = eachDay(opts.from, opts.to, 400);
  const cfd = days.map((day) => {
    const t = Math.min(Date.parse(day) + DAY_MS - 1, now);
    const row = { day, todo: 0, in_progress: 0, done: 0 };
    for (const i of work) {
      const c = categoryAt(i, t);
      if (c) row[c]++;
    }
    return row;
  });
  const wip = cfd.map((r) => ({ day: r.day, count: r.in_progress }));

  // Aging WIP: how long have in-progress items been going, compared with past cycle times?
  const aging = work
    .filter((i) => i.statusCategory === 'in_progress')
    .map((i) => {
      const s = startedAt(i) ?? i.createdAt;
      const ageDays = Math.max(1, Math.ceil((now - Date.parse(s)) / DAY_MS));
      const risk: 'ok' | 'watch' | 'at_risk' = cycle.p85 && ageDays > cycle.p85 ? 'at_risk' : cycle.p50 && ageDays > cycle.p50 ? 'watch' : 'ok';
      return { key: i.key, summary: i.summary, status: i.status, assignee: i.assignee?.name ?? null, ageDays, risk };
    })
    .sort((a, b) => b.ageDays - a.ageDays);

  // Time in each status for items completed in range → flow efficiency and bottleneck
  const waitSet = new Set(settings.waitStatuses.map((s) => s.toLowerCase()));
  const statusTime = new Map<string, number[]>();
  let activeTotal = 0;
  let cycleTotal = 0;
  const doneKeys = new Set(done.map((d) => d.key));
  for (const i of work) {
    if (!doneKeys.has(i.key)) continue;
    const start = startedAt(i);
    const end = doneAt(i);
    if (!start || !end) continue;
    const perStatus = new Map<string, number>();
    const trans = i.transitions.filter((t) => Date.parse(t.at) >= Date.parse(start) && Date.parse(t.at) <= Date.parse(end));
    for (let k = 0; k < trans.length; k++) {
      const t = trans[k];
      if (t.toCategory === 'done') continue;
      const next = trans[k + 1];
      const until = next ? Date.parse(next.at) : Date.parse(end);
      const ms = Math.max(0, until - Date.parse(t.at));
      perStatus.set(t.to, (perStatus.get(t.to) ?? 0) + ms);
    }
    for (const [st, ms] of perStatus) {
      const list = statusTime.get(st) ?? [];
      list.push(ms / DAY_MS);
      statusTime.set(st, list);
      cycleTotal += ms;
      if (!waitSet.has(st.toLowerCase())) activeTotal += ms;
    }
  }
  const timeInStatus = [...statusTime.entries()]
    .map(([status, list]) => ({ status, avgDays: round(mean(list)), isWait: waitSet.has(status.toLowerCase()) }))
    .sort((a, b) => b.avgDays - a.avgDays);
  const bottleneck = timeInStatus[0]?.status ?? null;

  return {
    range: { from: dayKey(opts.from), to: dayKey(opts.to) },
    cycleTime: cycle,
    leadTime: lead,
    throughputPerWeek,
    avgThroughputPerWeek: round(mean(throughputPerWeek.map((w) => w.count))),
    scatter: done,
    cfd,
    wip,
    avgWip: round(mean(wip.map((w) => w.count))),
    aging,
    flowEfficiencyPct: cycleTotal > 0 ? round((activeTotal / cycleTotal) * 100) : 0,
    timeInStatus,
    bottleneck,
  };
}

/** Daily throughput samples (including zero days), used by the Monte Carlo forecast. */
export function dailyThroughput(issues: Issue[], from: string, to: string): number[] {
  const counts = new Map<string, number>(eachDay(from, to).map((d) => [d, 0]));
  for (const d of completedItems(issues, from, to)) counts.set(d.doneDay, (counts.get(d.doneDay) ?? 0) + 1);
  return [...counts.values()];
}
