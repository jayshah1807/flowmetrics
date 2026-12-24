// Ticket Health and Backlog Health.
// Each open ticket is checked against readiness rules. Every rule has a weight,
// so the backlog score says "how ready is our work, weighted by what matters".
import type { Issue, ProjectSettings, Sprint } from './types.js';
import { DEFAULT_PROJECT_SETTINGS } from './types.js';
import { daysBetween, round } from './stats.js';

export type HealthRuleId =
  | 'missing_assignee'
  | 'missing_estimate'
  | 'missing_epic'
  | 'missing_description'
  | 'missing_acceptance_criteria'
  | 'oversized'
  | 'stale'
  | 'changed_after_sprint_start'
  | 'overdue'
  | 'flagged';

export interface HealthRule {
  id: HealthRuleId;
  label: string;
  weight: number; // how much it counts in the score
  severity: 'low' | 'medium' | 'high';
  hint: string; // what to do about it
}

export const HEALTH_RULES: Record<HealthRuleId, HealthRule> = {
  missing_assignee: { id: 'missing_assignee', label: 'No assignee', weight: 2, severity: 'medium', hint: 'Assign an owner before the sprint starts.' },
  missing_estimate: { id: 'missing_estimate', label: 'No estimate', weight: 3, severity: 'high', hint: 'Add story points so the team can plan capacity.' },
  missing_epic: { id: 'missing_epic', label: 'No epic / parent', weight: 1, severity: 'low', hint: 'Link it to an epic so progress rolls up.' },
  missing_description: { id: 'missing_description', label: 'Description too short', weight: 2, severity: 'medium', hint: 'Describe the problem and the expected outcome.' },
  missing_acceptance_criteria: { id: 'missing_acceptance_criteria', label: 'No acceptance criteria', weight: 2, severity: 'medium', hint: 'Add acceptance criteria (e.g. Given / When / Then).' },
  oversized: { id: 'oversized', label: 'Too big for one sprint', weight: 2, severity: 'medium', hint: 'Split it into smaller stories.' },
  stale: { id: 'stale', label: 'Stale', weight: 1, severity: 'low', hint: 'Not updated for a long time. Refine it or close it.' },
  changed_after_sprint_start: { id: 'changed_after_sprint_start', label: 'Added after sprint start', weight: 1, severity: 'low', hint: 'Scope changed mid-sprint. Discuss trade-offs with the team.' },
  overdue: { id: 'overdue', label: 'Overdue', weight: 2, severity: 'high', hint: 'Past its due date and not done.' },
  flagged: { id: 'flagged', label: 'Flagged / impeded', weight: 1, severity: 'medium', hint: 'Marked as impeded in Jira. Unblock it.' },
};

const ACCEPTANCE_PATTERNS = [/acceptance criteria/i, /\bgiven\b[\s\S]*\bwhen\b[\s\S]*\bthen\b/i, /definition of done/i, /^\s*[-*]\s*\[[ x]\]/im];

export function hasAcceptanceCriteria(description: string): boolean {
  return ACCEPTANCE_PATTERNS.some((rx) => rx.test(description || ''));
}

export interface TicketHealth {
  key: string;
  summary: string;
  type: string;
  status: string;
  assignee: string | null;
  problems: HealthRuleId[];
  score: number; // 0-100 for this ticket
}

/** Which rules apply to this issue type? Bugs don't need epics; sub-tasks don't need estimates. */
function rulesFor(issue: Issue): HealthRuleId[] {
  const type = issue.type.toLowerCase();
  const base: HealthRuleId[] = ['missing_assignee', 'missing_description', 'stale', 'overdue', 'flagged', 'changed_after_sprint_start'];
  if (type === 'epic') return ['missing_description', 'stale', 'overdue'];
  if (type.includes('sub')) return base;
  if (type === 'bug') return [...base, 'missing_estimate', 'oversized'];
  return [...base, 'missing_estimate', 'missing_epic', 'missing_acceptance_criteria', 'oversized'];
}

export function ticketHealth(
  issue: Issue,
  opts: { now?: string; settings?: ProjectSettings; sprintsById?: Map<number, Sprint> } = {},
): TicketHealth {
  const now = opts.now ?? new Date().toISOString();
  const s = opts.settings ?? DEFAULT_PROJECT_SETTINGS;
  const applicable = rulesFor(issue);
  const problems: HealthRuleId[] = [];

  const check = (id: HealthRuleId, failed: boolean) => {
    if (applicable.includes(id) && failed) problems.push(id);
  };

  // Assignee matters most once the work is planned into a sprint or started
  const planned = issue.currentSprintId !== null || issue.statusCategory === 'in_progress';
  check('missing_assignee', planned && !issue.assignee);
  check('missing_estimate', issue.storyPoints === null || issue.storyPoints === undefined);
  check('missing_epic', !issue.epicKey);
  check('missing_description', (issue.description || '').trim().length < 30);
  check('missing_acceptance_criteria', !hasAcceptanceCriteria(issue.description));
  check('oversized', (issue.storyPoints ?? 0) > s.maxStoryPoints);
  check('stale', daysBetween(issue.updatedAt, now) > s.staleAfterDays);
  check('overdue', !!issue.dueDate && Date.parse(issue.dueDate) < Date.parse(now) && issue.statusCategory !== 'done');
  check('flagged', issue.flagged);

  if (issue.currentSprintId !== null && opts.sprintsById) {
    const sprint = opts.sprintsById.get(issue.currentSprintId);
    if (sprint?.startDate) {
      const added = issue.sprintChanges.filter((c) => c.sprintId === sprint.id && c.change === 'added');
      const lastAdd = added[added.length - 1];
      check('changed_after_sprint_start', !!lastAdd && Date.parse(lastAdd.at) > Date.parse(sprint.startDate));
    }
  }

  const possible = applicable.reduce((acc, id) => acc + HEALTH_RULES[id].weight, 0);
  const lost = problems.reduce((acc, id) => acc + HEALTH_RULES[id].weight, 0);
  const score = possible ? Math.round(((possible - lost) / possible) * 100) : 100;

  return { key: issue.key, summary: issue.summary, type: issue.type, status: issue.status, assignee: issue.assignee?.name ?? null, problems, score };
}

export interface BacklogHealth {
  score: number;
  openIssues: number;
  readyIssues: number; // no problems at all
  readyPct: number;
  readyPoints: number; // estimated points that are fully ready
  byRule: { id: HealthRuleId; label: string; count: number; pct: number; severity: string }[];
  worst: TicketHealth[]; // lowest scores first
}

/** Backlog = open (not done) issues. The score is the average weighted ticket score. */
export function backlogHealth(
  issues: Issue[],
  opts: { now?: string; settings?: ProjectSettings; sprints?: Sprint[]; worstLimit?: number } = {},
): BacklogHealth {
  const sprintsById = new Map((opts.sprints ?? []).map((s) => [s.id, s]));
  const open = issues.filter((i) => i.statusCategory !== 'done');
  if (open.length === 0) {
    return { score: 100, openIssues: 0, readyIssues: 0, readyPct: 100, readyPoints: 0, byRule: [], worst: [] };
  }
  const results = open.map((i) => ticketHealth(i, { now: opts.now, settings: opts.settings, sprintsById }));
  const score = Math.round(results.reduce((a, r) => a + r.score, 0) / results.length);
  const ready = results.filter((r) => r.problems.length === 0);
  const readyKeys = new Set(ready.map((r) => r.key));

  const counts = new Map<HealthRuleId, number>();
  for (const r of results) for (const p of r.problems) counts.set(p, (counts.get(p) ?? 0) + 1);

  const byRule = [...counts.entries()]
    .map(([id, count]) => ({ id, label: HEALTH_RULES[id].label, count, pct: round((count / open.length) * 100), severity: HEALTH_RULES[id].severity }))
    .sort((a, b) => b.count - a.count);

  const worst = [...results]
    .filter((r) => r.problems.length > 0)
    .sort((a, b) => a.score - b.score || a.key.localeCompare(b.key, undefined, { numeric: true }))
    .slice(0, opts.worstLimit ?? 50);

  return {
    score,
    openIssues: open.length,
    readyIssues: ready.length,
    readyPct: round((ready.length / open.length) * 100),
    readyPoints: open.filter((i) => readyKeys.has(i.key)).reduce((a, i) => a + (i.storyPoints ?? 0), 0),
    byRule,
    worst,
  };
}
