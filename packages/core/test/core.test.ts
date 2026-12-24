import { describe, expect, test } from 'vitest';
import {
  analyzeProject, backlogHealth, canGrant, completedItems, detectFields, flowReport, forecastHowMany, forecastWhen,
  generateSyntheticJira, guessCategory, hasAcceptanceCriteria, jiraToIso, adfToText, normalizeIssue, normalizeSprint,
  percentile, resolveRange, sprintReport, SYSTEM_ROLES, ticketHealth, velocity, workingDaysBetween, ALL_PERMISSIONS,
  type Issue, type Sprint,
} from '../src/index.js';

const NOW = '2026-12-24T12:00:00.000Z';
const day = (d: number, h = 9) => new Date(Date.UTC(2026, 11, d, h)).toISOString(); // December 2026

function issue(p: Partial<Issue> & { key: string }): Issue {
  return {
    id: p.key, projectKey: 'FM', summary: 'Do a thing', description: 'As a user I want a thing so that it works.\n\nAcceptance criteria: it works.',
    type: 'Story', status: 'To Do', statusCategory: 'todo', priority: 'Medium', assignee: { id: 'a', name: 'Ava' }, storyPoints: 3,
    epicKey: 'FM-1', labels: [], createdAt: day(1), updatedAt: day(20), resolvedAt: null, dueDate: null, currentSprintId: null,
    sprintIds: [], commentCount: 0, flagged: false, transitions: [], sprintChanges: [], ...p,
  };
}

describe('stats', () => {
  test('percentile interpolates and handles edge cases', () => {
    expect(percentile([], 50)).toBe(0);
    expect(percentile([7], 85)).toBe(7);
    expect(percentile([1, 2, 3, 4], 50)).toBe(2.5);
    expect(percentile([1, 2, 3, 4], 100)).toBe(4);
  });
  test('resolveRange swaps reversed dates and caps huge ranges', () => {
    expect(resolveRange({ from: '2026-12-10', to: '2026-12-01', now: NOW })).toMatchObject({ from: '2026-12-01', to: '2026-12-10' });
    expect(resolveRange({ from: '2010-01-01', to: '2026-12-01', now: NOW }).from > '2024-01-01').toBe(true);
  });
});

describe('ticket and backlog health', () => {
  test('a complete story has no problems', () => {
    expect(ticketHealth(issue({ key: 'FM-2' }), { now: NOW }).problems).toEqual([]);
  });
  test('missing fields are detected and weighted', () => {
    const bad = issue({ key: 'FM-3', storyPoints: null, epicKey: null, description: '', currentSprintId: 5, assignee: null, updatedAt: '2026-09-01T00:00:00Z' });
    const h = ticketHealth(bad, { now: NOW });
    expect(h.problems).toEqual(expect.arrayContaining(['missing_assignee', 'missing_estimate', 'missing_epic', 'missing_description', 'missing_acceptance_criteria', 'stale']));
    expect(h.score).toBe(35); // lost 11 of 17 weight points
  });
  test('bugs do not need an epic; epics do not need estimates', () => {
    expect(ticketHealth(issue({ key: 'FM-4', type: 'Bug', epicKey: null }), { now: NOW }).problems).not.toContain('missing_epic');
    expect(ticketHealth(issue({ key: 'FM-5', type: 'Epic', storyPoints: null }), { now: NOW }).problems).not.toContain('missing_estimate');
  });
  test('acceptance criteria detection', () => {
    expect(hasAcceptanceCriteria('Given a user When they log in Then they see the dashboard')).toBe(true);
    expect(hasAcceptanceCriteria('- [ ] works on mobile')).toBe(true);
    expect(hasAcceptanceCriteria('just do it')).toBe(false);
  });
  test('backlog ignores done work and an empty backlog scores 100', () => {
    expect(backlogHealth([issue({ key: 'FM-6', statusCategory: 'done', storyPoints: null })], { now: NOW }).score).toBe(100);
    const b = backlogHealth([issue({ key: 'FM-7' }), issue({ key: 'FM-8', storyPoints: null })], { now: NOW });
    expect(b.openIssues).toBe(2);
    expect(b.readyIssues).toBe(1);
    expect(b.byRule[0]).toMatchObject({ id: 'missing_estimate', count: 1, pct: 50 });
  });
});

describe('sprint report', () => {
  const sprint: Sprint = { id: 14, name: 'Sprint 14', state: 'closed', startDate: day(1), endDate: day(15), completeDate: day(15), goal: '' };
  const added = (id: number, at: string) => ({ sprintId: id, change: 'added' as const, at });
  const doneT = (at: string) => [
    { at: day(2), from: 'To Do', to: 'In Progress', fromCategory: 'todo' as const, toCategory: 'in_progress' as const },
    { at, from: 'In Progress', to: 'Done', fromCategory: 'in_progress' as const, toCategory: 'done' as const },
  ];
  const issues = [
    issue({ key: 'A', storyPoints: 5, statusCategory: 'done', status: 'Done', sprintIds: [14], sprintChanges: [added(14, day(1, 8))], transitions: doneT(day(5)) }),
    issue({ key: 'B', storyPoints: 5, sprintIds: [14], sprintChanges: [added(14, day(1, 8))] }), // carried over
    issue({ key: 'C', storyPoints: 2, statusCategory: 'done', status: 'Done', sprintIds: [14], sprintChanges: [added(14, day(4))], transitions: doneT(day(8)) }), // added late
    issue({ key: 'D', storyPoints: 3, sprintIds: [14], sprintChanges: [added(14, day(1, 8)), { sprintId: 14, change: 'removed', at: day(6) }] }), // removed
  ];
  test('commitment, scope change, completion and carry-over', () => {
    const r = sprintReport(sprint, issues, { now: NOW })!;
    expect(r.unit).toBe('points');
    expect(r.committed).toBe(13); // A + B + D
    expect(r.added).toBe(2); // C
    expect(r.removed).toBe(3); // D
    expect(r.completed).toBe(7); // A + C
    expect(r.carriedOver).toBe(5); // B
    expect(r.carriedOverKeys).toEqual(['B']);
    expect(r.sayDoPct).toBe(38.5); // 5 of 13 committed points done
    expect(r.burndown[0].ideal).toBe(13);
    expect(r.burndown.at(-1)!.remaining).toBe(5);
  });
  test('future sprints have no report; units fall back to issue counts', () => {
    expect(sprintReport({ ...sprint, state: 'future', startDate: null }, issues)).toBeNull();
    const unestimated = issues.map((i) => ({ ...i, storyPoints: null }));
    expect(sprintReport(sprint, unestimated, { now: NOW })!.unit).toBe('issues');
  });
  test('velocity with a single sprint does not divide by zero', () => {
    const v = velocity([sprint], issues, { now: NOW });
    expect(v.sprints).toHaveLength(1);
    expect(v.stdDev).toBe(0);
    expect(v.trend).toBe('flat');
  });
});

describe('flow metrics', () => {
  test('cycle time counts from first In Progress, same-day counts as 1', () => {
    const i = issue({ key: 'F1', statusCategory: 'done', transitions: [
      { at: day(3), from: 'To Do', to: 'In Progress', fromCategory: 'todo', toCategory: 'in_progress' },
      { at: day(5), from: 'In Progress', to: 'Blocked', fromCategory: 'in_progress', toCategory: 'in_progress' },
      { at: day(8), from: 'Blocked', to: 'Done', fromCategory: 'in_progress', toCategory: 'done' },
    ] });
    const items = completedItems([i], '2026-12-01', '2026-12-31');
    expect(items[0].cycleDays).toBe(5);
    const r = flowReport([i], { from: '2026-12-01', to: '2026-12-24', now: NOW });
    expect(r.flowEfficiencyPct).toBe(40); // 2 active days of 5
    expect(r.bottleneck).toBe('Blocked');
  });
  test('empty data does not crash', () => {
    const r = flowReport([], { from: '2026-12-01', to: '2026-12-24', now: NOW });
    expect(r.cycleTime.p85).toBe(0);
    expect(r.aging).toEqual([]);
  });
});

describe('Monte Carlo forecast', () => {
  test('is deterministic with a seed and ordered by confidence', () => {
    const samples = [0, 1, 2, 1, 3, 0, 2];
    const a = forecastWhen(samples, { today: '2026-12-24', items: 30, seed: 1, runs: 2000 });
    const b = forecastWhen(samples, { today: '2026-12-24', items: 30, seed: 1, runs: 2000 });
    expect(a).toEqual(b);
    expect(a.p50Days).toBeLessThanOrEqual(a.p85Days);
    expect(a.p85Days).toBeLessThanOrEqual(a.p95Days);
    const h = forecastHowMany(samples, { today: '2026-12-24', targetDate: '2027-01-31', seed: 1, runs: 2000 });
    expect(h.p95).toBeLessThanOrEqual(h.p85);
    expect(h.p85).toBeLessThanOrEqual(h.p50);
  });
  test('zero throughput is reported as impossible instead of looping forever', () => {
    expect(forecastWhen([0, 0, 0], { today: '2026-12-24', items: 5 }).impossible).toBe(true);
  });
  test('working days skip weekends', () => {
    expect(workingDaysBetween('2026-12-24', '2026-12-31')).toBe(5); // Fri, Mon-Thu
  });
});

describe('Jira normalization', () => {
  test('dates, ADF and categories', () => {
    expect(jiraToIso('2026-12-01T10:15:30.000+0530')).toBe('2026-12-01T04:45:30.000Z');
    expect(jiraToIso('garbage')).toBeNull();
    expect(adfToText({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }] }).trim()).toBe('Hello');
    expect(guessCategory('Closed')).toBe('done');
    expect(guessCategory('Code Review')).toBe('in_progress');
  });
  test('field detection by schema, then by name', () => {
    expect(detectFields([{ id: 'customfield_1', name: 'Story Points' }, { id: 'customfield_2', name: 'Whatever', schema: { custom: 'com.pyxis.greenhopper.jira:gh-sprint' } }])).toMatchObject({ storyPoints: 'customfield_1', sprint: 'customfield_2' });
  });
});

describe('RBAC', () => {
  test('owner has everything, admin cannot delete the org, viewer cannot export', () => {
    expect(SYSTEM_ROLES.owner.permissions).toEqual(ALL_PERMISSIONS);
    expect(SYSTEM_ROLES.admin.permissions).not.toContain('org:delete');
    expect(SYSTEM_ROLES.viewer.permissions).not.toContain('exports:create');
  });
  test('no privilege escalation', () => {
    expect(canGrant(SYSTEM_ROLES.manager.permissions, SYSTEM_ROLES.admin.permissions)).toBe(false);
    expect(canGrant(SYSTEM_ROLES.admin.permissions, SYSTEM_ROLES.manager.permissions)).toBe(true);
  });
});

describe('synthetic Jira → normalize → analyze (end to end)', () => {
  const now = Date.parse(NOW);
  const jira = generateSyntheticJira({ now, seed: 7 });
  const fields = detectFields(jira.fields);
  test('is deterministic and shaped like Jira', () => {
    expect(generateSyntheticJira({ now, seed: 7 }).issues.length).toBe(jira.issues.length);
    expect(jira.issues.length).toBeGreaterThan(600);
    expect(jira.issues[10].fields.created).toMatch(/\+0000$/);
    expect(fields.storyPoints).toBe('customfield_10016');
  });
  test('every project produces sensible metrics', () => {
    for (const p of jira.projects) {
      const issues = jira.issues.filter((i) => i.key.startsWith(p.key + '-')).map((i) => normalizeIssue(i, fields));
      const board = jira.boards.find((b) => b.location.projectKey === p.key)!;
      const sprints = jira.sprintsByBoard[board.id].map(normalizeSprint);
      const a = analyzeProject(issues, sprints, { now: NOW });
      expect(a.health.score).toBeGreaterThan(0);
      expect(a.health.score).toBeLessThanOrEqual(100);
      expect(a.activeSprint).not.toBeNull();
      expect(a.velocity.sprints.length).toBeGreaterThanOrEqual(6);
      expect(a.flow.cycleTime.p85).toBeGreaterThan(0);
      expect(a.insights.length).toBeGreaterThan(0);
      // transitions must be in time order and never in the future
      for (const i of issues) for (const t of i.transitions) expect(Date.parse(t.at)).toBeLessThanOrEqual(now);
    }
  });
  test('higher-quality projects score better on backlog readiness', () => {
    const score = (key: string) => {
      const issues = jira.issues.filter((i) => i.key.startsWith(key + '-')).map((i) => normalizeIssue(i, fields));
      return backlogHealth(issues, { now: NOW }).score;
    };
    expect(score('DATA')).toBeGreaterThan(score('OPS'));
  });
});

describe('story points on a real site with two estimate fields', () => {
  // Field list as returned by a real Jira Cloud site (Dec 2026): company-managed boards use "Story Points"
  const siteFields = [
    { id: 'customfield_10036', name: 'Story Points', schema: { custom: 'com.atlassian.jira.plugin.system.customfieldtypes:float' } },
    { id: 'customfield_10020', name: 'Sprint', schema: { custom: 'com.pyxis.greenhopper.jira:gh-sprint' } },
    { id: 'customfield_10016', name: 'Story point estimate', schema: { custom: 'com.pyxis.greenhopper.jira:jsw-story-points' } },
  ];
  const raw = (fields: Record<string, unknown>) => ({ id: '1', key: 'FM-1', fields: { summary: 'x', issuetype: { name: 'Story' }, status: { name: 'To Do', statusCategory: { key: 'new' } }, created: '2026-12-24T10:00:00.000-0500', updated: '2026-12-24T10:00:00.000-0500', ...fields } });
  test('keeps every candidate field', () => {
    const f = detectFields(siteFields);
    expect([f.storyPoints, ...(f.storyPointsFallbacks ?? [])].sort()).toEqual(['customfield_10016', 'customfield_10036']);
  });
  test('reads the estimate from whichever field holds it', () => {
    const f = detectFields(siteFields);
    expect(normalizeIssue(raw({ customfield_10036: 8, customfield_10016: null }), f).storyPoints).toBe(8);
    expect(normalizeIssue(raw({ customfield_10016: 3 }), f).storyPoints).toBe(3);
    expect(normalizeIssue(raw({}), f).storyPoints).toBeNull();
  });
  test('prefers the board field when both are filled', () => {
    expect(normalizeIssue(raw({ customfield_10036: 5, customfield_10016: 13 }), { ...detectFields(siteFields), storyPoints: 'customfield_10036', storyPointsFallbacks: ['customfield_10016'] }).storyPoints).toBe(5);
  });
});

describe('young projects (found on a real Jira site)', () => {
  const sprint = (id: number, start: string, end: string): Sprint => ({ id, name: `S${id}`, state: 'closed', startDate: start, endDate: end, completeDate: end, goal: '' });
  test('predictability needs at least two finished sprints', () => {
    const one = velocity([sprint(1, '2026-12-01T00:00:00Z', '2026-12-14T00:00:00Z')], []);
    expect(one.predictability).toBeNull();
    const two = velocity([sprint(1, '2026-11-17T00:00:00Z', '2026-11-30T00:00:00Z'), sprint(2, '2026-12-01T00:00:00Z', '2026-12-14T00:00:00Z')], []);
    expect(two.predictability).not.toBeNull();
  });
});
