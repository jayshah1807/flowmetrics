// Loads a project's issues/sprints and runs the core analysis, with caching.
// Cache keys contain the project's data_version, so every sync automatically
// creates fresh keys (no stale dashboards, no manual invalidation needed).
import type { Request } from 'express';
import { analyzeProject, dayKey, DEFAULT_PROJECT_SETTINGS, resolveRange, type Issue, type ProjectAnalysis, type ProjectSettings, type Sprint } from '@flowmetric/core';
import { getDb } from '../context.js';
import { cached } from '../lib/cache.js';
import { notFound } from '../lib/errors.js';
import { visibleProjectsFilter } from '../middleware/auth.js';

export interface ProjectRow {
  id: string;
  org_id: string;
  key: string;
  name: string;
  team_id: string | null;
  team_name: string | null;
  settings: Partial<ProjectSettings>;
  data_version: number;
  last_synced_at: string | null;
  integration_id: string;
}

/** A project the caller may see, or 404 (never 403, so we don't leak that it exists). */
export async function getVisibleProject(req: Request, projectId: string): Promise<ProjectRow> {
  if (!/^[0-9a-f-]{36}$/i.test(projectId)) throw notFound('Project');
  const vis = visibleProjectsFilter(req, 'p', 3);
  const { rows } = await getDb().query<ProjectRow>(
    `SELECT p.id, p.org_id, p.key, p.name, p.team_id, t.name AS team_name, p.settings, p.data_version, p.last_synced_at, p.integration_id
       FROM projects p LEFT JOIN teams t ON t.id = p.team_id
      WHERE p.org_id = $1 AND p.id = $2 AND p.is_active AND ${vis.sql}`,
    [req.org!.orgId, projectId, ...vis.params],
  );
  if (!rows[0]) throw notFound('Project');
  return rows[0];
}

export async function listVisibleProjects(req: Request): Promise<ProjectRow[]> {
  const vis = visibleProjectsFilter(req, 'p', 2);
  const { rows } = await getDb().query<ProjectRow>(
    `SELECT p.id, p.org_id, p.key, p.name, p.team_id, t.name AS team_name, p.settings, p.data_version, p.last_synced_at, p.integration_id
       FROM projects p LEFT JOIN teams t ON t.id = p.team_id
      WHERE p.org_id = $1 AND p.is_active AND ${vis.sql}
      ORDER BY p.key`,
    [req.org!.orgId, ...vis.params],
  );
  return rows;
}

export function settingsOf(p: Pick<ProjectRow, 'settings'>): ProjectSettings {
  return { ...DEFAULT_PROJECT_SETTINGS, ...(p.settings ?? {}) };
}

export async function loadProjectData(p: Pick<ProjectRow, 'id' | 'data_version'>): Promise<{ issues: Issue[]; sprints: Sprint[] }> {
  return cached(`a:${p.id}:${p.data_version}:raw`, 120, async () => {
    const db = getDb();
    const [issues, sprints] = await Promise.all([
      db.query<{ data: Issue }>('SELECT data FROM issues WHERE project_id = $1', [p.id]),
      db.query<{ data: Sprint }>('SELECT data FROM sprints WHERE project_id = $1 ORDER BY start_date NULLS LAST', [p.id]),
    ]);
    return { issues: issues.rows.map((r) => r.data), sprints: sprints.rows.map((r) => r.data) };
  });
}

export async function analysisFor(p: ProjectRow, range: { from?: string; to?: string } = {}): Promise<ProjectAnalysis> {
  const r = resolveRange(range);
  const settings = settingsOf(p);
  // "now" matters (aging, staleness), so the key also includes today's date
  const key = `a:${p.id}:${p.data_version}:${r.from}:${r.to}:${dayKey(Date.now())}:${JSON.stringify(p.settings ?? {})}`;
  return cached(key, 300, async () => {
    const { issues, sprints } = await loadProjectData(p);
    return analyzeProject(issues, sprints, { from: r.from, to: r.to, settings });
  });
}
