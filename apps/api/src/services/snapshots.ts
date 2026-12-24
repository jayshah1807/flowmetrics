// Daily metric snapshots → trend lines and the portfolio heatmap.
// The first time a project syncs we backfill 30 days by replaying Jira history.
import { analyzeProject, dayKey, DAY_MS, issuesAsOf, sprintsAsOf } from '@flowmetric/core';
import { getDb } from '../context.js';
import { loadProjectData, settingsOf, type ProjectRow } from './metrics.js';

export async function snapshotProject(p: ProjectRow, days = 1) {
  const { issues, sprints } = await loadProjectData(p);
  const settings = settingsOf(p);
  // Don't invent history: skip days before the project's first issue existed
  const firstDay = issues.length ? dayKey(issues.reduce((m, i) => (i.createdAt < m ? i.createdAt : m), issues[0].createdAt)) : dayKey(new Date().toISOString());
  for (let d = days - 1; d >= 0; d--) {
    const asOf = new Date(Date.now() - d * DAY_MS).toISOString();
    if (d > 0 && dayKey(asOf) < firstDay) continue;
    const a = d === 0 ? analyzeProject(issues, sprints, { settings }) : analyzeProject(issuesAsOf(issues, asOf), sprintsAsOf(sprints, asOf), { settings, now: asOf });
    const metrics = {
      cycleP85: a.flow.cycleTime.p85,
      throughputWeek: a.flow.avgThroughputPerWeek,
      wip: a.flow.aging.length,
      openBugs: a.bugs.openBugs,
      sprintCompletion: a.activeSprint?.completionPct ?? null,
      velocity: a.velocity.average,
    };
    await getDb().query(
      `INSERT INTO metric_snapshots (org_id, project_id, day, health_score, backlog_score, metrics) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (project_id, day) DO UPDATE SET health_score = EXCLUDED.health_score, backlog_score = EXCLUDED.backlog_score, metrics = EXCLUDED.metrics`,
      [p.org_id, p.id, dayKey(asOf), a.health.score, a.backlog.score, metrics],
    );
  }
}

/** Snapshot every active project of an org (backfill 30 days where there is no history yet). */
export async function snapshotOrg(orgId: string) {
  const { rows } = await getDb().query<ProjectRow & { has_history: boolean }>(
    `SELECT p.*, NULL AS team_name, EXISTS (SELECT 1 FROM metric_snapshots s WHERE s.project_id = p.id AND s.day < current_date) AS has_history
       FROM projects p WHERE p.org_id = $1 AND p.is_active AND p.data_version > 0`,
    [orgId],
  );
  for (const p of rows) await snapshotProject(p, p.has_history ? 1 : 30);
}
