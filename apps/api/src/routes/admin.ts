// Alerts, notifications, audit log, API keys, saved views, live events (SSE).
import { Router } from 'express';
import { z } from 'zod';
import { ALL_PERMISSIONS, canGrant } from '@flowmetric/core';
import { getDb } from '../context.js';
import { audit } from '../lib/audit.js';
import { subscribe } from '../lib/bus.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { badRequest, forbidden, notFound, unauthorized } from '../lib/errors.js';
import { assertSafeOutboundUrl } from '../lib/net.js';
import { rateLimit } from '../lib/ratelimit.js';
import { signJwt, verifyJwt } from '../lib/tokens.js';
import { body, decodeCursor, encodeCursor, query, toCsv } from '../lib/validate.js';
import { API_KEY_PREFIX, requirePerm, requireUser } from '../middleware/auth.js';
import { ALERT_METRICS, evaluateAlerts, webhookSigningSecret } from '../services/alerts.js';
import { getVisibleProject } from '../services/metrics.js';

export const adminRouter = Router({ mergeParams: true });
const uuid = z.string().uuid();

// ---------- Alert rules ----------
const ruleInput = z.object({
  name: z.string().trim().min(2).max(80),
  projectId: uuid.nullable().default(null),
  metric: z.enum(Object.keys(ALERT_METRICS) as [keyof typeof ALERT_METRICS, ...(keyof typeof ALERT_METRICS)[]]),
  operator: z.enum(['lt', 'gt']),
  threshold: z.number().finite().min(-1e6).max(1e6),
  severity: z.enum(['info', 'warning', 'critical']).default('warning'),
  channels: z.object({ inApp: z.boolean().default(true), slackWebhookUrl: z.string().url().optional().or(z.literal('')), webhookUrl: z.string().url().optional().or(z.literal('')) }).default({ inApp: true }),
  enabled: z.boolean().default(true),
  cooldownMinutes: z.number().int().min(5).max(10080).default(240),
});

async function checkChannels(c: z.infer<typeof ruleInput>['channels']) {
  if (c.slackWebhookUrl) await assertSafeOutboundUrl(c.slackWebhookUrl, /^hooks\.slack\.com$/);
  if (c.webhookUrl) await assertSafeOutboundUrl(c.webhookUrl);
  return { inApp: c.inApp, slackWebhookUrl: c.slackWebhookUrl || undefined, webhookUrl: c.webhookUrl || undefined };
}

adminRouter.get('/alerts/metrics', requirePerm('alerts:read'), (_req, res) => {
  res.json(Object.entries(ALERT_METRICS).map(([id, m]) => ({ id, label: m.label, unit: m.unit })));
});

adminRouter.get('/alerts/signing-secret', requirePerm('alerts:manage'), (req, res) => {
  res.json({ secret: webhookSigningSecret(req.org!.orgId), header: 'X-Flowmetric-Signature', timestampHeader: 'X-Flowmetric-Timestamp', scheme: 'sha256=hex(HMAC_SHA256(secret, `${timestamp}.${rawBody}`))' });
});

adminRouter.get('/alerts', requirePerm('alerts:read'), async (req, res) => {
  const { rows } = await getDb().query(
    `SELECT a.id, a.name, a.project_id, p.key AS project_key, a.metric, a.operator, a.threshold, a.severity, a.channels, a.enabled, a.cooldown_minutes, a.last_triggered_at, a.created_at
       FROM alert_rules a LEFT JOIN projects p ON p.id = a.project_id WHERE a.org_id = $1 ORDER BY a.created_at`,
    [req.org!.orgId],
  );
  // Webhook URLs are secrets: only managers see them
  const canManage = req.org!.permissions.includes('alerts:manage');
  res.json(rows.map((r) => ({ ...r, channels: canManage ? r.channels : { inApp: r.channels.inApp, slack: !!r.channels.slackWebhookUrl, webhook: !!r.channels.webhookUrl } })));
});

adminRouter.post('/alerts', requirePerm('alerts:manage'), async (req, res) => {
  const input = body(req, ruleInput);
  if (input.projectId) await getVisibleProject(req, input.projectId);
  const channels = await checkChannels(input.channels);
  const { rows } = await getDb().query(
    `INSERT INTO alert_rules (org_id, name, project_id, metric, operator, threshold, severity, channels, enabled, cooldown_minutes, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [req.org!.orgId, input.name, input.projectId, input.metric, input.operator, input.threshold, input.severity, channels, input.enabled, input.cooldownMinutes, req.org!.userId],
  );
  await audit(req, { orgId: req.org!.orgId, action: 'alert.created', targetType: 'alert_rule', targetId: rows[0].id, metadata: { name: input.name, metric: input.metric } });
  res.status(201).json({ id: rows[0].id });
});

adminRouter.patch('/alerts/:id', requirePerm('alerts:manage'), async (req, res) => {
  const input = body(req, ruleInput.partial());
  if (input.projectId) await getVisibleProject(req, input.projectId);
  const channels = input.channels ? await checkChannels(input.channels) : null;
  const { rows } = await getDb().query(
    `UPDATE alert_rules SET name = COALESCE($3, name), project_id = CASE WHEN $4 THEN $5::uuid ELSE project_id END, metric = COALESCE($6, metric), operator = COALESCE($7, operator),
       threshold = COALESCE($8, threshold), severity = COALESCE($9, severity), channels = COALESCE($10, channels), enabled = COALESCE($11, enabled), cooldown_minutes = COALESCE($12, cooldown_minutes)
     WHERE org_id = $1 AND id = $2 RETURNING id`,
    [req.org!.orgId, uuid.parse(req.params.id), input.name ?? null, input.projectId !== undefined, input.projectId ?? null, input.metric ?? null, input.operator ?? null, input.threshold ?? null, input.severity ?? null, channels, input.enabled ?? null, input.cooldownMinutes ?? null],
  );
  if (!rows[0]) throw notFound('Alert rule');
  await audit(req, { orgId: req.org!.orgId, action: 'alert.updated', targetType: 'alert_rule', targetId: rows[0].id });
  res.status(204).end();
});

adminRouter.delete('/alerts/:id', requirePerm('alerts:manage'), async (req, res) => {
  const del = await getDb().query('DELETE FROM alert_rules WHERE org_id = $1 AND id = $2', [req.org!.orgId, uuid.parse(req.params.id)]);
  if (!del.rowCount) throw notFound('Alert rule');
  await audit(req, { orgId: req.org!.orgId, action: 'alert.deleted', targetType: 'alert_rule', targetId: String(req.params.id) });
  res.status(204).end();
});

/** Dry run: shows the current value per project without sending anything. */
adminRouter.post('/alerts/:id/test', requirePerm('alerts:manage'), rateLimit({ name: 'alert-test', limit: 20, windowSec: 60 }), async (req, res) => {
  const id = uuid.parse(req.params.id);
  const { rows } = await getDb().query('SELECT * FROM alert_rules WHERE org_id = $1 AND id = $2', [req.org!.orgId, id]);
  if (!rows[0]) throw notFound('Alert rule');
  const { breached } = await import('../services/alerts.js');
  const { analysisFor, listVisibleProjects } = await import('../services/metrics.js');
  const projects = (await listVisibleProjects(req)).filter((p) => !rows[0].project_id || p.id === rows[0].project_id);
  const results = await Promise.all(
    projects.map(async (p) => {
      const value = (ALERT_METRICS as any)[rows[0].metric].get(await analysisFor(p));
      return { projectKey: p.key, value, wouldTrigger: breached(value, rows[0]) };
    }),
  );
  res.json(results);
});

adminRouter.post('/alerts/evaluate', requirePerm('alerts:manage'), rateLimit({ name: 'alert-eval', limit: 5, windowSec: 60 }), async (req, res) => {
  res.json(await evaluateAlerts(req.org!.orgId, { ignoreCooldown: true }));
});

// ---------- Notifications (per user) ----------
adminRouter.get('/notifications', requireUser, async (req, res) => {
  const { rows } = await getDb().query('SELECT id, severity, title, body, link, read_at, created_at FROM notifications WHERE org_id = $1 AND user_id = $2 ORDER BY created_at DESC LIMIT 50', [req.org!.orgId, req.org!.userId]);
  const unread = await getDb().query('SELECT count(*)::int AS n FROM notifications WHERE org_id = $1 AND user_id = $2 AND read_at IS NULL', [req.org!.orgId, req.org!.userId]);
  res.json({ items: rows, unread: unread.rows[0].n });
});

adminRouter.post('/notifications/read', requireUser, async (req, res) => {
  const { ids } = body(req, z.object({ ids: z.array(uuid).max(500).optional() }));
  await getDb().query(`UPDATE notifications SET read_at = now() WHERE org_id = $1 AND user_id = $2 AND read_at IS NULL ${ids ? 'AND id = ANY($3::uuid[])' : ''}`, ids ? [req.org!.orgId, req.org!.userId, ids] : [req.org!.orgId, req.org!.userId]);
  res.status(204).end();
});

// ---------- Audit log ----------
const auditQuery = z.object({ action: z.string().max(60).optional(), actor: z.string().max(120).optional(), from: z.string().optional(), to: z.string().optional(), limit: z.coerce.number().int().min(1).max(200).default(50), cursor: z.string().optional() });

function auditWhere(orgId: string, f: z.infer<typeof auditQuery>) {
  const where = ['org_id = $1'];
  const params: unknown[] = [orgId];
  if (f.action) {
    params.push(`${f.action.replace(/[\\%_]/g, (m) => '\\' + m)}%`);
    where.push(`action LIKE $${params.length}`);
  }
  if (f.actor) {
    params.push(`%${f.actor.replace(/[\\%_]/g, (m) => '\\' + m)}%`);
    where.push(`actor_name ILIKE $${params.length}`);
  }
  if (f.from && !Number.isNaN(Date.parse(f.from))) {
    params.push(new Date(f.from));
    where.push(`created_at >= $${params.length}`);
  }
  if (f.to && !Number.isNaN(Date.parse(f.to))) {
    params.push(new Date(Date.parse(f.to) + 864e5));
    where.push(`created_at < $${params.length}`);
  }
  return { where, params };
}

adminRouter.get('/audit', requirePerm('audit:read'), async (req, res) => {
  const f = query(req, auditQuery);
  const { where, params } = auditWhere(req.org!.orgId, f);
  const cur = decodeCursor<[number]>(f.cursor);
  if (cur) {
    params.push(cur[0]);
    where.push(`id < $${params.length}`);
  }
  params.push(f.limit + 1);
  const { rows } = await getDb().query(`SELECT id, actor_type, actor_name, action, target_type, target_id, metadata, ip, created_at FROM audit_logs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT $${params.length}`, params);
  const page = rows.slice(0, f.limit);
  res.json({ items: page, nextCursor: rows.length > f.limit ? encodeCursor([page[page.length - 1].id]) : null });
});

adminRouter.get('/audit.csv', requirePerm('audit:read'), requirePerm('exports:create'), async (req, res) => {
  const f = query(req, auditQuery);
  const { where, params } = auditWhere(req.org!.orgId, f);
  const { rows } = await getDb().query(`SELECT created_at, actor_type, actor_name, action, target_type, target_id, ip, metadata::text AS metadata FROM audit_logs WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT 100000`, params);
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="audit-log.csv"');
  res.send('\uFEFF' + toCsv(rows, ['created_at', 'actor_type', 'actor_name', 'action', 'target_type', 'target_id', 'ip', 'metadata']));
});

// ---------- API keys ----------
adminRouter.get('/api-keys', requirePerm('apikeys:manage'), async (req, res) => {
  const { rows } = await getDb().query(
    `SELECT k.id, k.name, k.prefix, k.permissions, k.last_used_at, k.expires_at, k.revoked_at, k.created_at, u.name AS created_by
       FROM api_keys k LEFT JOIN users u ON u.id = k.created_by WHERE k.org_id = $1 ORDER BY k.created_at DESC`,
    [req.org!.orgId],
  );
  res.json(rows);
});

adminRouter.post('/api-keys', requireUser, requirePerm('apikeys:manage'), async (req, res) => {
  const input = body(req, z.object({ name: z.string().trim().min(2).max(60), permissions: z.array(z.string()).min(1), expiresInDays: z.number().int().min(1).max(365).nullable().default(90) }));
  if (!input.permissions.every((p) => (ALL_PERMISSIONS as string[]).includes(p))) throw badRequest('Unknown permission');
  if (!canGrant(req.org!.permissions, input.permissions)) throw forbidden('A key cannot have permissions you do not have');
  if (input.permissions.some((p) => ['org:delete', 'apikeys:manage', 'roles:manage', 'members:update', 'members:remove'].includes(p))) {
    throw badRequest('API keys cannot manage people, roles, keys or delete the organization');
  }
  const prefix = randomToken(6).replace(/[^a-zA-Z0-9]/g, 'x').slice(0, 8);
  const key = `${API_KEY_PREFIX}${prefix}_${randomToken(32)}`;
  const { rows } = await getDb().query('INSERT INTO api_keys (org_id, name, prefix, key_hash, permissions, created_by, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, name, prefix, permissions, expires_at', [
    req.org!.orgId,
    input.name,
    prefix,
    sha256(key),
    [...new Set(input.permissions)],
    req.org!.userId,
    input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 864e5) : null,
  ]);
  await audit(req, { orgId: req.org!.orgId, action: 'apikey.created', targetType: 'api_key', targetId: rows[0].id, metadata: { name: input.name, permissions: input.permissions } });
  res.status(201).json({ ...rows[0], key }); // the full key is shown ONCE
});

adminRouter.delete('/api-keys/:id', requirePerm('apikeys:manage'), async (req, res) => {
  const r = await getDb().query('UPDATE api_keys SET revoked_at = now() WHERE org_id = $1 AND id = $2 AND revoked_at IS NULL', [req.org!.orgId, uuid.parse(req.params.id)]);
  if (!r.rowCount) throw notFound('API key');
  await audit(req, { orgId: req.org!.orgId, action: 'apikey.revoked', targetType: 'api_key', targetId: String(req.params.id) });
  res.status(204).end();
});

// ---------- Saved views ----------
adminRouter.get('/views', requireUser, async (req, res) => {
  const { rows } = await getDb().query('SELECT v.id, v.name, v.page, v.state, v.shared, v.user_id = $2 AS mine, u.name AS owner FROM saved_views v JOIN users u ON u.id = v.user_id WHERE v.org_id = $1 AND (v.user_id = $2 OR v.shared) ORDER BY v.name', [req.org!.orgId, req.org!.userId]);
  res.json(rows);
});

adminRouter.post('/views', requireUser, async (req, res) => {
  const input = body(req, z.object({ name: z.string().trim().min(1).max(80), page: z.string().max(200), state: z.record(z.string(), z.unknown()), shared: z.boolean().default(false) }));
  if (input.shared && !req.org!.permissions.includes('views:share')) throw forbidden('You cannot share views');
  if (JSON.stringify(input.state).length > 10_000) throw badRequest('View is too large');
  const { rows } = await getDb().query('INSERT INTO saved_views (org_id, user_id, name, page, state, shared) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id', [req.org!.orgId, req.org!.userId, input.name, input.page, input.state, input.shared]);
  res.status(201).json({ id: rows[0].id });
});

adminRouter.delete('/views/:id', requireUser, async (req, res) => {
  const r = await getDb().query('DELETE FROM saved_views WHERE org_id = $1 AND id = $2 AND user_id = $3', [req.org!.orgId, uuid.parse(req.params.id), req.org!.userId]);
  if (!r.rowCount) throw notFound('View');
  res.status(204).end();
});

// ---------- Live events (Server-Sent Events) ----------
// EventSource can't send headers, so the browser first gets a 60-second ticket.
adminRouter.post('/events/ticket', requireUser, async (req, res) => {
  res.json({ ticket: await signJwt({ sub: req.org!.userId, org: req.org!.orgId }, { audience: 'sse', expiresIn: '60s' }) });
});

const openStreams = new Map<string, number>();
export const eventsRouter = Router({ mergeParams: true });
eventsRouter.get('/', async (req, res) => {
  const t = await verifyJwt<{ sub: string; org: string }>(String(req.query.ticket ?? ''), 'sse');
  if (!t || t.org !== (req.params as any).orgId) throw unauthorized('Invalid or expired ticket');
  const count = openStreams.get(t.sub) ?? 0;
  if (count >= 5) return res.status(429).json({ error: { code: 'too_many_streams', message: 'Too many open tabs' } });
  openStreams.set(t.sub, count + 1);
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write('retry: 5000\n\n');
  const unsub = subscribe((e) => {
    if (e.orgId !== t.org || (e.userId && e.userId !== t.sub)) return;
    res.write(`event: ${e.type}\ndata: ${JSON.stringify(e.data)}\n\n`);
  });
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(ping);
    unsub();
    openStreams.set(t.sub, Math.max(0, (openStreams.get(t.sub) ?? 1) - 1));
  });
});
