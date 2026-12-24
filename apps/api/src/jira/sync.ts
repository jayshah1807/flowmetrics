// Jira → Flowmetric sync.
//  full:        every issue of every project (first run, nightly), deletes issues that vanished
//  incremental: only issues updated since the last sync (with a 1-day overlap for time zones)
// Only one sync per integration runs at a time (claimed with an atomic UPDATE).
import { DEFAULT_PROJECT_SETTINGS, detectFields, normalizeIssue, normalizeSprint, ticketHealth, type FieldMap, type Sprint, type StatusCategory } from '@flowmetric/core';
import { getDb } from '../context.js';
import { publish } from '../lib/bus.js';
import { invalidateLocal } from '../lib/cache.js';
import { conflict, notFound } from '../lib/errors.js';
import { logger } from '../logger.js';
import { JiraClient, JiraRateLimitError } from './client.js';
import { clientFor, type IntegrationRow } from './connection.js';

export type SyncMode = 'full' | 'incremental';

/** JQL wants "yyyy/MM/dd HH:mm" */
export function jqlDate(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const idx = i++;
        out[idx] = await fn(items[idx]);
      }
    }),
  );
  return out;
}

export async function runSync(integrationId: string, opts: { mode?: SyncMode; trigger: string; client?: JiraClient }): Promise<{ runId: string; issues: number; deleted: number }> {
  const db = getDb();
  // Claim the integration. A stuck "running" older than 30 minutes is treated as crashed.
  const claim = await db.query<IntegrationRow & { last_sync_at: string | null }>(
    `UPDATE integrations SET sync_status = 'running', sync_started_at = now()
      WHERE id = $1 AND status NOT IN ('reauth_required', 'needs_site_selection')
        AND (sync_status <> 'running' OR sync_started_at < now() - interval '30 minutes')
      RETURNING *`,
    [integrationId],
  );
  const integration = claim.rows[0];
  if (!integration) {
    const exists = await db.query('SELECT sync_status, status FROM integrations WHERE id = $1', [integrationId]);
    if (!exists.rows[0]) throw notFound('Integration');
    if (exists.rows[0].status !== 'connected' && exists.rows[0].status !== 'pending' && exists.rows[0].status !== 'error') throw conflict('This connection needs attention before it can sync');
    throw conflict('A sync is already running for this connection');
  }

  const mode: SyncMode = opts.mode ?? (integration.last_sync_at ? 'incremental' : 'full');
  const orgId = integration.org_id;
  const { rows: runRows } = await db.query('INSERT INTO sync_runs (org_id, integration_id, trigger, mode) VALUES ($1, $2, $3, $4) RETURNING id', [orgId, integrationId, opts.trigger, mode]);
  const runId: string = runRows[0].id;
  const warnings: string[] = [];
  const client = opts.client ?? clientFor(integration);
  let totalIssues = 0;
  let totalDeleted = 0;
  let projectCount = 0;
  publish({ orgId, type: 'sync.started', data: { integrationId, runId, mode } });

  try {
    // 1. Field ids differ per Jira site, so detect them (or use the admin's override)
    const fieldMap: FieldMap = detectFields(await client.fields());
    if (integration.settings.storyPointsField) fieldMap.storyPoints = integration.settings.storyPointsField;
    if (!fieldMap.storyPoints) warnings.push('No story points field found. Metrics will count issues instead of points.');

    const statusCats = new Map<string, StatusCategory>();
    try {
      for (const s of await client.statuses()) {
        const k = s.statusCategory?.key;
        statusCats.set(s.name.toLowerCase(), k === 'done' ? 'done' : k === 'new' ? 'todo' : 'in_progress');
      }
    } catch {
      warnings.push('Could not read workflow statuses; status categories are inferred from issues.');
    }

    // 2. Projects
    let jiraProjects = await client.projects();
    const wanted = integration.settings.projectKeys?.map((k) => k.toUpperCase());
    if (wanted?.length) jiraProjects = jiraProjects.filter((p) => wanted.includes(p.key));
    if (!jiraProjects.length) warnings.push('No projects found. Check the account has "Browse projects" permission.');

    const baseFields = ['summary', 'description', 'issuetype', 'status', 'priority', 'assignee', 'reporter', 'created', 'updated', 'resolutiondate', 'duedate', 'labels', 'parent', 'comment', 'project', fieldMap.sprint, fieldMap.flagged, fieldMap.epicLink];

    for (const jp of jiraProjects) {
      projectCount++;
      const { rows: pr } = await db.query(
        `INSERT INTO projects (org_id, integration_id, external_id, key, name)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id, key) DO UPDATE SET name = EXCLUDED.name, external_id = EXCLUDED.external_id, integration_id = EXCLUDED.integration_id, is_active = true
         RETURNING id, settings, last_synced_at`,
        [orgId, integrationId, String(jp.id), jp.key, jp.name],
      );
      const project = pr[0];
      const settings = { ...DEFAULT_PROJECT_SETTINGS, ...(integration.settings.waitStatuses ? { waitStatuses: integration.settings.waitStatuses } : {}), ...(project.settings ?? {}) };

      // 3. Sprints (scrum boards only; kanban boards and missing Agile scopes are not fatal)
      const sprints: Sprint[] = [];
      // Story points: an explicit setting wins, then the field the project's board estimates in, then any candidate
      const projectFields: FieldMap = { ...fieldMap };
      let allBoards: { id: number; type: string }[] = [];
      try {
        allBoards = await client.boards(jp.key);
        if (!integration.settings.storyPointsField) {
          for (const b of allBoards) {
            const est = await client.boardEstimationField(b.id).catch(() => null);
            if (est) {
              projectFields.storyPoints = est;
              projectFields.storyPointsFallbacks = [fieldMap.storyPoints, ...(fieldMap.storyPointsFallbacks ?? [])].filter((x): x is string => !!x && x !== est);
              break;
            }
          }
        }
      } catch {
        /* boards need Jira Software access; fall back to detected fields */
      }
      const fieldsList = [...new Set([...baseFields, projectFields.storyPoints, ...(projectFields.storyPointsFallbacks ?? [])].filter(Boolean) as string[])];
      try {
        const boards = allBoards.filter((b) => b.type === 'scrum');
        const seen = new Set<number>();
        for (const b of boards) {
          for (const raw of await client.sprints(b.id)) {
            const s = normalizeSprint(raw);
            if (seen.has(s.id)) continue; // a sprint can show up on several boards
            seen.add(s.id);
            sprints.push(s);
            await db.query(
              `INSERT INTO sprints (org_id, project_id, external_id, data, state, start_date) VALUES ($1, $2, $3, $4, $5, $6)
               ON CONFLICT (project_id, external_id) DO UPDATE SET data = EXCLUDED.data, state = EXCLUDED.state, start_date = EXCLUDED.start_date`,
              [orgId, project.id, s.id, s, s.state, s.startDate],
            );
          }
        }
      } catch (err) {
        warnings.push(`${jp.key}: sprints unavailable (${(err as Error).message}). Sprint metrics will be empty.`);
      }
      const sprintsById = new Map(sprints.map((s) => [s.id, s]));

      // 4. Issues
      const since = mode === 'incremental' && project.last_synced_at ? new Date(new Date(project.last_synced_at).getTime() - 24 * 3600_000) : null;
      const jql = `project = "${jp.key}"${since ? ` AND updated >= "${jqlDate(since)}"` : ''} ORDER BY updated ASC`;
      const seenIds = new Set<string>();
      const now = new Date().toISOString();

      for await (const page of client.searchIssues(jql, fieldsList)) {
        // Search returns only recent changelog entries; fetch the rest when needed
        await mapLimit(page, 5, async (raw: any) => {
          const cl = raw.changelog;
          if (cl && cl.total > (cl.histories?.length ?? 0)) raw.changelog = { ...cl, histories: await client.changelog(raw.id) };
        });
        await db.tx(async (q) => {
          for (const raw of page) {
            const issue = normalizeIssue(raw, projectFields, statusCats);
            seenIds.add(issue.id);
            const h = ticketHealth(issue, { now, settings, sprintsById });
            await q.query('DELETE FROM issues WHERE org_id = $1 AND external_id = $2 AND project_id <> $3', [orgId, issue.id, project.id]); // moved between projects
            await q.query(
              `INSERT INTO issues (org_id, project_id, external_id, key, summary, issue_type, status, status_category, priority, assignee_name, epic_key, story_points, current_sprint_id, health_score, problems, created_at, updated_at, resolved_at, data, synced_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19, now())
               ON CONFLICT (project_id, external_id) DO UPDATE SET key = EXCLUDED.key, summary = EXCLUDED.summary, issue_type = EXCLUDED.issue_type, status = EXCLUDED.status,
                 status_category = EXCLUDED.status_category, priority = EXCLUDED.priority, assignee_name = EXCLUDED.assignee_name, epic_key = EXCLUDED.epic_key,
                 story_points = EXCLUDED.story_points, current_sprint_id = EXCLUDED.current_sprint_id, health_score = EXCLUDED.health_score, problems = EXCLUDED.problems,
                 created_at = EXCLUDED.created_at, updated_at = EXCLUDED.updated_at, resolved_at = EXCLUDED.resolved_at, data = EXCLUDED.data, synced_at = now()`,
              [orgId, project.id, issue.id, issue.key, issue.summary.slice(0, 1000), issue.type, issue.status, issue.statusCategory, issue.priority, issue.assignee?.name ?? null, issue.epicKey, issue.storyPoints, issue.currentSprintId, h.score, h.problems, issue.createdAt, issue.updatedAt, issue.resolvedAt, issue],
            );
          }
        });
        totalIssues += page.length;
        publish({ orgId, type: 'sync.progress', data: { integrationId, runId, project: jp.key, issues: totalIssues } });
      }

      if (mode === 'full') {
        // Anything we didn't see in Jira was deleted (or moved out of reach)
        const del = await db.query('DELETE FROM issues WHERE project_id = $1 AND NOT (external_id = ANY($2::text[]))', [project.id, [...seenIds]]);
        totalDeleted += del.rowCount ?? 0;
      }
      await db.query('UPDATE projects SET data_version = data_version + 1, last_synced_at = now() WHERE id = $1', [project.id]);
      invalidateLocal(`a:${project.id}:`);
    }

    // Projects removed from Jira (or from the filter) are hidden, not deleted
    if (jiraProjects.length) {
      await db.query('UPDATE projects SET is_active = false WHERE integration_id = $1 AND NOT (key = ANY($2::text[]))', [integrationId, jiraProjects.map((p) => p.key)]);
    }

    await db.query(
      `UPDATE integrations SET sync_status = 'idle', status = 'connected', last_error = NULL, last_sync_at = now()${mode === 'full' ? ', last_full_sync_at = now()' : ''} WHERE id = $1`,
      [integrationId],
    );
    await db.query(`UPDATE sync_runs SET status = 'succeeded', finished_at = now(), projects = $2, issues_upserted = $3, issues_deleted = $4, api_calls = $5, warnings = $6 WHERE id = $1`, [runId, projectCount, totalIssues, totalDeleted, client.calls, JSON.stringify(warnings)]);
    publish({ orgId, type: 'sync.finished', data: { integrationId, runId, issues: totalIssues, deleted: totalDeleted, warnings } });
    publish({ orgId, type: 'data.updated', data: { integrationId } });
    logger.info({ integrationId, mode, issues: totalIssues, calls: client.calls }, 'sync finished');

    // Alerts run on fresh data (imported lazily to avoid a circular import)
    const { evaluateAlerts } = await import('../services/alerts.js');
    await evaluateAlerts(orgId).catch((err) => logger.error({ err }, 'alert evaluation failed'));
    const { snapshotOrg } = await import('../services/snapshots.js');
    await snapshotOrg(orgId).catch((err) => logger.error({ err }, 'snapshot failed'));
    return { runId, issues: totalIssues, deleted: totalDeleted };
  } catch (err) {
    const rate = err instanceof JiraRateLimitError;
    const message = rate ? `Jira rate limit reached. Sync will resume${err.resetAt ? ` after ${err.resetAt}` : ' later'}.` : (err as Error).message;
    await db.query(`UPDATE integrations SET sync_status = 'idle', status = CASE WHEN status = 'reauth_required' THEN status ELSE 'error' END, last_error = $2 WHERE id = $1`, [integrationId, message]);
    await db.query(`UPDATE sync_runs SET status = $2, finished_at = now(), projects = $3, issues_upserted = $4, api_calls = $5, warnings = $6, error = $7 WHERE id = $1`, [runId, rate ? 'rate_limited' : 'failed', projectCount, totalIssues, client.calls, JSON.stringify(warnings), message]);
    publish({ orgId, type: 'sync.failed', data: { integrationId, runId, error: message } });
    logger.warn({ integrationId, err: message }, 'sync failed');
    throw err;
  }
}

/** Fire-and-forget for HTTP handlers: start the sync, report failures in the sync log. */
export function startSync(integrationId: string, mode: SyncMode | undefined, trigger: string) {
  runSync(integrationId, { mode, trigger }).catch(() => {});
}
