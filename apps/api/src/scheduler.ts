// Background jobs. With many API instances, only ONE runs the scheduler:
// whoever holds a Postgres advisory lock is the leader (no extra infrastructure).
//  - periodic incremental sync (every SYNC_INTERVAL_MIN), nightly full sync (catches deletions)
//  - daily metric snapshots for trend lines
//  - refresh OAuth webhooks before their 30-day expiry
//  - clean up expired sessions and invitations
import { config } from './config.js';
import { getDb } from './context.js';
import { runSync } from './jira/sync.js';
import { registerDynamicWebhooks } from './routes/integrations.js';
import { clientFor, type IntegrationRow } from './jira/connection.js';
import { snapshotOrg } from './services/snapshots.js';
import { logger } from './logger.js';

const LEADER_LOCK = 7310002;
let timer: NodeJS.Timeout | null = null;
let running = false;

async function isLeader(): Promise<boolean> {
  const db = getDb();
  if (db.kind === 'pglite') return true; // single process
  const { rows } = await db.query<{ ok: boolean }>('SELECT pg_try_advisory_lock($1) AS ok', [LEADER_LOCK]);
  return rows[0]?.ok === true;
}

export async function tick() {
  if (running) return;
  running = true;
  try {
    if (!(await isLeader())) return;
    const db = getDb();

    // 1. Syncs that are due (one at a time per integration is guaranteed by runSync's claim)
    const { rows: due } = await db.query<{ id: string; full: boolean }>(
      `SELECT id, (last_full_sync_at IS NULL OR last_full_sync_at < now() - interval '24 hours') AS full FROM integrations
        WHERE status IN ('connected', 'error', 'pending') AND sync_status <> 'running'
          AND (last_sync_at IS NULL OR last_sync_at < now() - make_interval(mins => $1))
        ORDER BY last_sync_at NULLS FIRST LIMIT 10`,
      [config.SYNC_INTERVAL_MIN],
    );
    for (const i of due) await runSync(i.id, { mode: i.full ? 'full' : 'incremental', trigger: 'schedule' }).catch(() => {});

    // 2. Daily snapshots: orgs whose projects have no snapshot for today yet
    const { rows: orgs } = await db.query<{ org_id: string }>(
      `SELECT DISTINCT p.org_id FROM projects p WHERE p.is_active AND p.data_version > 0
          AND NOT EXISTS (SELECT 1 FROM metric_snapshots s WHERE s.project_id = p.id AND s.day = current_date) LIMIT 20`,
    );
    for (const o of orgs) await snapshotOrg(o.org_id).catch((err) => logger.error({ err }, 'snapshot failed'));

    // 3. OAuth webhooks expire after 30 days: refresh at 20
    const { rows: hooks } = await db.query<IntegrationRow>(`SELECT * FROM integrations WHERE auth_type = 'oauth' AND status = 'connected' AND (webhook_refreshed_at IS NULL OR webhook_refreshed_at < now() - interval '20 days')`);
    for (const h of hooks) {
      try {
        if (h.webhook_ids?.length) {
          await clientFor(h).refreshWebhooks(h.webhook_ids);
          await db.query('UPDATE integrations SET webhook_refreshed_at = now() WHERE id = $1', [h.id]);
        } else await registerDynamicWebhooks(h.id);
      } catch (err) {
        logger.warn({ integrationId: h.id, err: (err as Error).message }, 'webhook refresh failed');
      }
    }

    // 4. Housekeeping
    await db.query("DELETE FROM refresh_tokens WHERE expires_at < now() - interval '7 days'");
    await db.query("DELETE FROM invitations WHERE accepted_at IS NULL AND expires_at < now() - interval '30 days'");
    await db.query("DELETE FROM notifications WHERE created_at < now() - interval '90 days'");
  } catch (err) {
    logger.error({ err }, 'scheduler tick failed');
  } finally {
    running = false;
  }
}

export function startScheduler(intervalMs = 60_000) {
  if (timer) return;
  timer = setInterval(() => void tick(), intervalMs);
  timer.unref();
  setTimeout(() => void tick(), 5_000).unref();
  logger.info('scheduler started');
}

export function stopScheduler() {
  if (timer) clearInterval(timer);
  timer = null;
}
