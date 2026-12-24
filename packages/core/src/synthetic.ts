// Synthetic Jira data, shaped exactly like Jira Cloud's REST API responses
// (issue fields, ADF descriptions, changelog histories, agile sprints).
// The demo connection serves this through a mock Jira transport, so the demo
// exercises the SAME adapter code path as a real Jira site.
import { DAY_MS, seededRandom } from './stats.js';

export const SP_FIELD = 'customfield_10016';
export const SPRINT_FIELD = 'customfield_10020';
export const FLAG_FIELD = 'customfield_10021';

export interface JiraUser { accountId: string; displayName: string; emailAddress?: string; active: boolean }
export interface JiraSprint { id: number; name: string; state: 'closed' | 'active' | 'future'; startDate?: string; endDate?: string; completeDate?: string; goal: string; originBoardId: number }
export interface JiraHistory { id: string; created: string; author: { accountId: string; displayName: string }; items: { field: string; fieldtype: string; from: string | null; fromString: string | null; to: string | null; toString: string | null }[] }
export interface JiraIssue { id: string; key: string; fields: Record<string, any>; changelog: { startAt: number; maxResults: number; total: number; histories: JiraHistory[] } }
export interface JiraProject { id: string; key: string; name: string; projectTypeKey: string; lead: { displayName: string } }
export interface JiraBoard { id: number; name: string; type: 'scrum' | 'kanban'; location: { projectKey: string; projectId: number } }

export interface SyntheticJira {
  site: string;
  users: JiraUser[];
  fields: { id: string; name: string; custom: boolean; schema?: { type: string; custom?: string } }[];
  projects: JiraProject[];
  boards: JiraBoard[];
  sprintsByBoard: Record<number, JiraSprint[]>;
  issues: JiraIssue[];
  teams: { name: string; members: string[]; projects: string[] }[];
}

const STATUS_CAT: Record<string, { key: 'new' | 'indeterminate' | 'done'; id: number; name: string }> = {
  'To Do': { key: 'new', id: 2, name: 'To Do' },
  'In Progress': { key: 'indeterminate', id: 4, name: 'In Progress' },
  'In Review': { key: 'indeterminate', id: 4, name: 'In Progress' },
  Blocked: { key: 'indeterminate', id: 4, name: 'In Progress' },
  QA: { key: 'indeterminate', id: 4, name: 'In Progress' },
  Done: { key: 'done', id: 3, name: 'Done' },
};

/** Jira Cloud date format: 2026-12-01T10:15:30.000+0000 */
export function jiraDate(t: number): string {
  return new Date(t).toISOString().replace('Z', '+0000');
}

export function adfDoc(text: string) {
  if (!text) return null;
  return {
    type: 'doc',
    version: 1,
    content: text.split('\n\n').map((para) => ({ type: 'paragraph', content: [{ type: 'text', text: para }] })),
  };
}

const TEAMS = [
  { name: 'Core Platform', members: ['Ava Chen', 'Liam Patel', 'Noah Kim', 'Sofia Rossi', 'Ethan Brooks'], projects: ['PLAT', 'API'] },
  { name: 'Experience', members: ['Mia Johnson', 'Lucas Silva', 'Zara Ahmed', 'Oliver Wright', 'Isla Murphy'], projects: ['WEB', 'MOB'] },
  { name: 'Data & Reliability', members: ['Arjun Mehta', 'Emma Novak', 'Kai Tanaka', 'Grace Okafor'], projects: ['DATA', 'OPS'] },
];

const PROJECTS = [
  { key: 'PLAT', name: 'Platform Services', quality: 0.78, capacity: 34, seed: 11 },
  { key: 'API', name: 'Public API', quality: 0.7, capacity: 26, seed: 23 },
  { key: 'WEB', name: 'Web App', quality: 0.62, capacity: 38, seed: 37 },
  { key: 'MOB', name: 'Mobile App', quality: 0.48, capacity: 28, seed: 41 },
  { key: 'DATA', name: 'Data Pipeline', quality: 0.84, capacity: 24, seed: 53 },
  { key: 'OPS', name: 'Ops & Reliability', quality: 0.45, capacity: 22, seed: 67 },
];

const EPIC_NAMES = ['Checkout redesign', 'SSO & SCIM', 'Performance budget', 'Observability', 'Onboarding v2', 'Billing migration', 'Search relevance', 'Offline mode', 'Data retention', 'Accessibility AA'];
const VERBS = ['Add', 'Fix', 'Refactor', 'Improve', 'Migrate', 'Validate', 'Cache', 'Instrument', 'Document', 'Harden'];
const THINGS = ['login flow', 'rate limiter', 'export to CSV', 'payment webhook', 'search index', 'dashboard filters', 'notification service', 'audit log', 'retry policy', 'feature flag', 'SSO callback', 'image upload', 'pagination', 'error boundary', 'session timeout', 'API versioning', 'cache warmup', 'dark mode', 'role editor', 'data import'];
const BUG_THINGS = ['crash on empty list', 'timezone off by one day', 'duplicate emails sent', 'slow query on reports', '500 on invalid token', 'memory leak in worker', 'wrong total in invoice', 'broken link in footer'];
const PRIORITIES = ['Highest', 'High', 'Medium', 'Medium', 'Medium', 'Low', 'Lowest'];
const POINTS = [1, 2, 2, 3, 3, 3, 5, 5, 8, 8, 13];

export function generateSyntheticJira(opts: { now?: number; seed?: number; sprints?: number } = {}): SyntheticJira {
  const now = opts.now ?? Date.now();
  const sprintCount = opts.sprints ?? 12;
  const users: JiraUser[] = TEAMS.flatMap((t) => t.members).map((name, i) => ({
    accountId: `5f${(1000 + i).toString(16)}acc${i}`,
    displayName: name,
    emailAddress: `${name.split(' ')[0].toLowerCase()}@example.com`,
    active: true,
  }));
  const byName = new Map(users.map((u) => [u.displayName, u]));
  const fields = [
    { id: 'summary', name: 'Summary', custom: false, schema: { type: 'string' } },
    { id: SP_FIELD, name: 'Story point estimate', custom: true, schema: { type: 'number', custom: 'com.pyxis.greenhopper.jira:jsw-story-points' } },
    { id: SPRINT_FIELD, name: 'Sprint', custom: true, schema: { type: 'array', custom: 'com.pyxis.greenhopper.jira:gh-sprint' } },
    { id: FLAG_FIELD, name: 'Flagged', custom: true, schema: { type: 'array', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:multicheckboxes' } },
  ];

  const projects: JiraProject[] = [];
  const boards: JiraBoard[] = [];
  const sprintsByBoard: Record<number, JiraSprint[]> = {};
  const issues: JiraIssue[] = [];
  let issueId = 10000;
  let historyId = 50000;
  let sprintId = 100;

  PROJECTS.forEach((p, pIdx) => {
    const rnd = seededRandom((opts.seed ?? 7) * 1000 + p.seed);
    const pick = <T>(list: T[]) => list[Math.floor(rnd() * list.length)];
    const team = TEAMS.find((t) => t.projects.includes(p.key))!;
    const members = team.members.map((n) => byName.get(n)!);
    const projectId = 10000 + pIdx;
    projects.push({ id: String(projectId), key: p.key, name: p.name, projectTypeKey: 'software', lead: { displayName: team.members[0] } });
    const boardId = 1 + pIdx;
    boards.push({ id: boardId, name: `${p.key} board`, type: 'scrum', location: { projectKey: p.key, projectId } });

    // Sprint calendar: `sprintCount` closed, 1 active (started 2-6 days ago), 1 future
    const activeStart = now - [6, 9, 4, 11, 7, 3][pIdx % 6] * DAY_MS - 9 * 60 * 60 * 1000; // sprints at different stages
    const sprints: JiraSprint[] = [];
    for (let k = -sprintCount; k <= 1; k++) {
      const start = activeStart + k * 14 * DAY_MS;
      const state = k < 0 ? 'closed' : k === 0 ? 'active' : 'future';
      const s: JiraSprint = { id: sprintId++, name: `${p.key} Sprint ${sprintCount + k + 1}`, state, goal: `Ship ${pick(EPIC_NAMES).toLowerCase()} milestone`, originBoardId: boardId };
      if (state !== 'future') {
        s.startDate = jiraDate(start);
        s.endDate = jiraDate(start + 14 * DAY_MS);
      }
      if (state === 'closed') s.completeDate = jiraDate(start + 14 * DAY_MS - 2 * 60 * 60 * 1000);
      sprints.push(s);
    }
    sprintsByBoard[boardId] = sprints;

    let n = 0;
    const epicKeys: string[] = [];
    const makeIssue = (o: { type: string; created: number; summary: string }) => {
      n++;
      const key = `${p.key}-${n}`;
      const good = () => rnd() < p.quality;
      const desc = good()
        ? `As a customer, I want to ${o.summary.toLowerCase()} so that my team can work without friction.\n\nAcceptance criteria:\n\nGiven a signed-in user, when they ${o.summary.toLowerCase()}, then the result is saved and visible.`
        : rnd() < 0.5
          ? `${o.summary}.`
          : '';
      const issue: JiraIssue = {
        id: String(issueId++),
        key,
        fields: {
          summary: o.summary,
          description: adfDoc(desc),
          issuetype: { name: o.type, subtask: false },
          status: { name: 'To Do', statusCategory: STATUS_CAT['To Do'] },
          priority: { name: o.type === 'Bug' ? pick(PRIORITIES.slice(0, 4)) : pick(PRIORITIES) },
          assignee: null,
          reporter: { accountId: members[0].accountId, displayName: members[0].displayName },
          created: jiraDate(o.created),
          updated: jiraDate(o.created),
          resolutiondate: null,
          duedate: rnd() < 0.12 ? new Date(o.created + (10 + Math.floor(rnd() * 50)) * DAY_MS).toISOString().slice(0, 10) : null,
          labels: rnd() < 0.5 ? [pick(['frontend', 'backend', 'security', 'perf', 'tech-debt', 'customer'])] : [],
          parent: null,
          [SP_FIELD]: o.type === 'Epic' ? null : good() || rnd() < 0.4 ? pick(POINTS) : null,
          [SPRINT_FIELD]: null,
          [FLAG_FIELD]: null,
          comment: { total: Math.floor(rnd() * 9), comments: [] },
          project: { id: String(projectId), key: p.key, name: p.name },
        },
        changelog: { startAt: 0, maxResults: 100, total: 0, histories: [] },
      };
      if (o.type !== 'Epic' && epicKeys.length && (good() || rnd() < 0.3)) {
        issue.fields.parent = { key: pick(epicKeys), fields: { issuetype: { name: 'Epic' }, summary: '' } };
      }
      issues.push(issue);
      return issue;
    };

    const history = (issue: JiraIssue, at: number, author: JiraUser, items: JiraHistory['items']) => {
      at = Math.min(at, now - 60_000);
      issue.changelog.histories.push({ id: String(historyId++), created: jiraDate(at), author: { accountId: author.accountId, displayName: author.displayName }, items });
      issue.fields.updated = jiraDate(Math.max(Date.parse(issue.fields.updated.replace('+0000', 'Z')), at));
    };
    const transition = (issue: JiraIssue, at: number, to: string, who: JiraUser) => {
      const from = issue.fields.status.name;
      if (from === to) return;
      history(issue, at, who, [{ field: 'status', fieldtype: 'jira', from: null, fromString: from, to: null, toString: to }]);
      issue.fields.status = { name: to, statusCategory: STATUS_CAT[to] };
      if (to === 'Done') issue.fields.resolutiondate = jiraDate(Math.min(at, now - 60_000));
      else issue.fields.resolutiondate = null;
    };
    const sprintIdsOf = (issue: JiraIssue): number[] => (issue.fields[SPRINT_FIELD] ?? []).map((s: JiraSprint) => s.id);
    const setSprints = (issue: JiraIssue, at: number, ids: number[], who: JiraUser) => {
      const before = sprintIdsOf(issue);
      history(issue, at, who, [{ field: 'Sprint', fieldtype: 'custom', from: before.join(', ') || null, fromString: before.map((id) => sprints.find((s) => s.id === id)?.name).join(', ') || null, to: ids.join(', ') || null, toString: ids.map((id) => sprints.find((s) => s.id === id)?.name).join(', ') || null }]);
      issue.fields[SPRINT_FIELD] = ids.length ? ids.map((id) => { const s = sprints.find((x) => x.id === id)!; return { id: s.id, name: s.name, state: s.state, boardId, startDate: s.startDate, endDate: s.endDate, completeDate: s.completeDate, goal: s.goal }; }) : null;
    };

    // Epics first
    const firstStart = Date.parse(sprints[0].startDate!.replace('+0000', 'Z'));
    for (let e = 0; e < 5; e++) {
      const epic = makeIssue({ type: 'Epic', created: firstStart - (20 + e * 3) * DAY_MS, summary: pick(EPIC_NAMES) });
      epicKeys.push(epic.key);
    }

    const newWorkItem = (createdAt: number) => {
      const isBug = rnd() < 0.2;
      return makeIssue({
        type: isBug ? 'Bug' : rnd() < 0.2 ? 'Task' : 'Story',
        created: createdAt,
        summary: isBug ? `Fix ${pick(BUG_THINGS)}` : `${pick(VERBS)} ${pick(THINGS)}`,
      });
    };

    // Simulate each sprint
    let carried: JiraIssue[] = [];
    for (let k = 0; k < sprints.length; k++) {
      const s = sprints[k];
      if (s.state === 'future') {
        // A few items planned into the next sprint already
        for (let x = 0; x < 4; x++) {
          const it = newWorkItem(now - (3 + x) * DAY_MS);
          setSprints(it, now - 2 * DAY_MS, [s.id], members[0]);
        }
        continue;
      }
      const start = Date.parse(s.startDate!.replace('+0000', 'Z'));
      const end = s.state === 'active' ? now : Date.parse(s.completeDate!.replace('+0000', 'Z'));
      const plannedEnd = Date.parse(s.endDate!.replace('+0000', 'Z'));
      const capacity = p.capacity * (0.8 + rnd() * 0.45);
      const scope: JiraIssue[] = [...carried];
      for (const it of carried) setSprints(it, start, [...sprintIdsOf(it), s.id], members[0]);
      let planned = carried.reduce((a, it) => a + (it.fields[SP_FIELD] ?? 3), 0);
      while (planned < capacity) {
        const it = newWorkItem(start - (1 + Math.floor(rnd() * 25)) * DAY_MS);
        setSprints(it, start - 60 * 60 * 1000, [s.id], members[0]);
        scope.push(it);
        planned += it.fields[SP_FIELD] ?? 3;
      }
      // Scope creep: items added mid-sprint (more in low-quality projects)
      const addCount = Math.floor(rnd() * (1 + (1 - p.quality) * 6));
      for (let a = 0; a < addCount; a++) {
        const at = start + (1 + rnd() * 8) * DAY_MS;
        if (at >= end) continue;
        const it = newWorkItem(at - rnd() * 3 * DAY_MS);
        setSprints(it, at, [s.id], members[0]);
        scope.push(it);
      }
      // Occasionally descope one item back to the backlog
      if (rnd() < 0.35 && scope.length > 3) {
        const victim = scope[scope.length - 1 - Math.floor(rnd() * 3)];
        const at = start + (3 + rnd() * 6) * DAY_MS;
        if (at < end && victim.fields.status.name === 'To Do') {
          setSprints(victim, at, sprintIdsOf(victim).filter((id) => id !== s.id), members[0]);
          scope.splice(scope.indexOf(victim), 1);
        }
      }

      // Work the items
      const next: JiraIssue[] = [];
      for (const it of scope) {
        const who = pick(members);
        if (!it.fields.assignee && (rnd() < 0.85 + p.quality * 0.1)) {
          it.fields.assignee = { accountId: who.accountId, displayName: who.displayName };
        }
        const pts = it.fields[SP_FIELD] ?? 3;
        const addedAt = Date.parse((it.changelog.histories.filter((h) => h.items[0].field === 'Sprint').at(-1)?.created ?? s.startDate!).replace('+0000', 'Z'));
        const wasStarted = it.fields.status.name !== 'To Do';
        const startWork = wasStarted ? addedAt : Math.max(addedAt, start) + rnd() * 6 * DAY_MS;
        // Cycle time grows with size; low-quality projects wait more
        const cycle = (0.6 + pts * 0.55) * DAY_MS * Math.exp((rnd() - 0.35) * 1.1) * (1.25 - p.quality * 0.4);
        const doneTime = startWork + cycle;
        if (startWork < end && !wasStarted) transition(it, startWork, 'In Progress', who);
        if (startWork < end && rnd() < (1 - p.quality) * 0.5) {
          const b = startWork + cycle * 0.3;
          if (b < end) {
            transition(it, b, 'Blocked', who);
            if (b + cycle * 0.25 < end) transition(it, b + cycle * 0.25, 'In Progress', who);
          }
        }
        const review = startWork + cycle * 0.65;
        if (review < end && it.fields.status.name === 'In Progress') transition(it, review, 'In Review', who);
        if (doneTime < end && doneTime < plannedEnd + DAY_MS) {
          if (it.fields.issuetype.name === 'Bug' && rnd() < 0.5 && it.fields.status.name !== 'QA') transition(it, review + (doneTime - review) * 0.5, 'QA', who);
          transition(it, doneTime, 'Done', who);
        } else if (s.state === 'closed') {
          next.push(it); // unfinished → carried into the next sprint
        } else if (it.fields.status.name !== 'To Do' && rnd() < 0.15) {
          it.fields[FLAG_FIELD] = [{ value: 'Impediment' }];
        }
      }
      carried = next;
    }

    // Backlog: refined and unrefined items not in any sprint, some stale
    const backlogSize = 30 + Math.floor(rnd() * 30);
    for (let b = 0; b < backlogSize; b++) {
      const created = now - (2 + Math.floor(rnd() * 160)) * DAY_MS;
      const it = newWorkItem(created);
      if (rnd() < 0.2) it.fields.assignee = { accountId: pick(members).accountId, displayName: pick(members).displayName };
      // Well-run teams refine their backlog; others let it go stale
      if (rnd() < 0.55 + p.quality * 0.4) {
        const touched = Math.max(created, now - Math.floor(rnd() * 21) * DAY_MS - 3 * 60 * 60 * 1000);
        it.fields.updated = jiraDate(touched);
      }
    }
  });

  // Jira returns changelog total for paging; keep counts consistent
  for (const it of issues) it.changelog.total = it.changelog.histories.length;
  return { site: 'https://demo-flowmetric.atlassian.net', users, fields, projects, boards, sprintsByBoard, issues, teams: TEAMS };
}
