// Audit log: who did what, when, from where. Written for every change.
import type { Request } from 'express';
import type { Queryable } from '../db/index.js';
import { getDb } from '../context.js';
import { logger } from '../logger.js';

export async function audit(
  req: Request | null,
  entry: { orgId: string; action: string; targetType?: string; targetId?: string; metadata?: Record<string, unknown>; actorType?: string; actorId?: string; actorName?: string },
  q: Queryable = getDb(),
) {
  const actorType = entry.actorType ?? (req?.principal?.type === 'api_key' ? 'api_key' : req?.principal ? 'user' : 'system');
  const actorId = entry.actorId ?? (req?.principal?.type === 'api_key' ? req.principal.apiKeyId : req?.principal?.userId) ?? null;
  const actorName = entry.actorName ?? req?.org?.actorName ?? null;
  try {
    await q.query(
      `INSERT INTO audit_logs (org_id, actor_type, actor_id, actor_name, action, target_type, target_id, metadata, ip)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [entry.orgId, actorType, actorId, actorName, entry.action, entry.targetType ?? null, entry.targetId ?? null, entry.metadata ?? {}, req?.ip ?? null],
    );
  } catch (err) {
    // Never let audit failures break the user's action, but make them loud
    logger.error({ err, action: entry.action }, 'audit write failed');
  }
}
