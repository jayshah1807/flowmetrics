import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { getDb } from '../context.js';
import { audit } from '../lib/audit.js';
import { encryptJson, hmacSha256, randomToken, safeEqual } from '../lib/crypto.js';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../lib/errors.js';
import { normalizeJiraSiteUrl } from '../lib/net.js';
import { rateLimit } from '../lib/ratelimit.js';
import { signJwt, verifyJwt } from '../lib/tokens.js';
import { body } from '../lib/validate.js';
import { requirePerm } from '../middleware/auth.js';
import { JiraClient, JiraError } from '../jira/client.js';
import { authorizeUrl, clientFor, exchangeCode, oauthConfigured, type IntegrationRow } from '../jira/connection.js';
import { runSync, startSync } from '../jira/sync.js';
import { logger } from '../logger.js';

export const integrationsRouter = Router({ mergeParams: true });
const uuid = z.string().uuid();

const PUBLIC_FIELDS = `id, auth_type, name, site_url, status, sync_status, sync_started_at, last_sync_at, last_full_sync_at, last_error, settings, webhook_refreshed_at, created_at,
  (SELECT count(*)::int FROM projects p WHERE p.integration_id = integrations.id AND p.is_active) AS project_count`;

async function getIntegration(orgId: string, id: string) {
  const { rows } = await getDb().query<IntegrationRow>('SELECT * FROM integrations WHERE org_id = $1 AND id = $2', [orgId, id]);
  if (!rows[0]) throw notFound('Integration');
  return rows[0];
}

integrationsRouter.get('/', requirePerm('integrations:read'), async (req, res) => {
  const { rows } = await getDb().query(`SELECT ${PUBLIC_FIELDS} FROM integrations WHERE org_id = $1 ORDER BY created_at`, [req.org!.orgId]);
  res.json({ integrations: rows, oauthAvailable: oauthConfigured() });
});

const settingsSchema = z.object({
  projectKeys: z.array(z.string().trim().toUpperCase().regex(/^[A-Z][A-Z0-9_]{1,19}$/)).max(200).optional(),
  storyPointsField: z.string().regex(/^customfield_\d+$/).optional(),
  waitStatuses: z.array(z.string().trim().min(1).max(60)).max(30).optional(),
});

integrationsRouter.post('/', requirePerm('integrations:manage'), rateLimit({ name: 'connect', limit: 10, windowSec: 600 }), async (req, res) => {
  const input = body(
    req,
    z.discriminatedUnion('type', [
      z.object({ type: z.literal('demo') }),
      z.object({ type: z.literal('api_token'), siteUrl: z.string().min(3).max(200), email: z.string().trim().email(), apiToken: z.string().trim().min(10).max(500), settings: settingsSchema.optional() }),
    ]),
  );
  const orgId = req.org!.orgId;
  const db = getDb();
  if (input.type === 'demo') {
    const existing = await db.query("SELECT id FROM integrations WHERE org_id = $1 AND auth_type = 'demo'", [orgId]);
    if (existing.rows.length) throw conflict('The demo data is already connected');
    const { rows } = await db.query(
      "INSERT INTO integrations (org_id, auth_type, name, site_url, webhook_secret, created_by) VALUES ($1, 'demo', 'Demo Jira (synthetic data)', 'https://demo-flowmetric.atlassian.net', $2, $3) RETURNING id",
      [orgId, randomToken(24), req.org!.userId],
    );
    await audit(req, { orgId, action: 'integration.created', targetType: 'integration', targetId: rows[0].id, metadata: { type: 'demo' } });
    startSync(rows[0].id, 'full', 'connect');
    return res.status(202).json({ id: rows[0].id });
  }

  // API token: validate the site URL (SSRF guard), then test the credentials BEFORE saving them
  const siteUrl = normalizeJiraSiteUrl(input.siteUrl);
  const dup = await db.query('SELECT 1 FROM integrations WHERE org_id = $1 AND site_url = $2', [orgId, siteUrl]);
  if (dup.rows.length) throw conflict('This Jira site is already connected');
  try {
    const me = await new JiraClient({ baseUrl: siteUrl, auth: { kind: 'basic', email: input.email, apiToken: input.apiToken }, maxRetries: 1, timeoutMs: 15_000 }).myself();
    logger.info({ orgId, jiraUser: me.accountId }, 'jira credentials verified');
  } catch (err) {
    const status = err instanceof JiraError ? err.status : 0;
    throw badRequest(status === 401 || status === 403 ? 'Jira rejected these credentials. Check the email and API token.' : `Could not reach Jira at ${siteUrl}.`);
  }
  const { rows } = await db.query(
    "INSERT INTO integrations (org_id, auth_type, name, site_url, credentials_enc, status, settings, webhook_secret, created_by) VALUES ($1, 'api_token', $2, $2, $3, 'connected', $4, $5, $6) RETURNING id",
    [orgId, siteUrl, encryptJson({ email: input.email, apiToken: input.apiToken }), input.settings ?? {}, randomToken(24), req.org!.userId],
  );
  await audit(req, { orgId, action: 'integration.created', targetType: 'integration', targetId: rows[0].id, metadata: { type: 'api_token', siteUrl } });
  startSync(rows[0].id, 'full', 'connect');
  res.status(202).json({ id: rows[0].id, webhookUrl: `${config.API_URL}/api/v1/webhooks/jira/${rows[0].id}` });
});

/** OAuth step 1: get Atlassian's consent page URL. `state` is signed so the callback can't be forged. */
integrationsRouter.post('/oauth/start', requirePerm('integrations:manage'), async (req, res) => {
  if (!oauthConfigured()) throw new HttpError(501, 'OAuth is not configured on this server. Set ATLASSIAN_CLIENT_ID and ATLASSIAN_CLIENT_SECRET.', 'oauth_not_configured');
  const state = await signJwt({ orgId: req.org!.orgId, userId: req.org!.userId, nonce: randomToken(8) }, { audience: 'oauth-state', expiresIn: '10m' });
  res.json({ url: authorizeUrl(state) });
});

integrationsRouter.patch('/:id', requirePerm('integrations:manage'), async (req, res) => {
  const integ = await getIntegration(req.org!.orgId, uuid.parse(req.params.id));
  const input = body(req, z.object({ name: z.string().trim().min(2).max(80).optional(), settings: settingsSchema.optional(), cloudId: z.string().optional() }));
  if (input.cloudId) {
    // Finish OAuth when the account had several Jira sites
    if (integ.status !== 'needs_site_selection') throw badRequest('This connection already has a site');
    const sites: { id: string; url: string }[] = (integ.settings as any).pendingSites ?? [];
    const site = sites.find((s) => s.id === input.cloudId);
    if (!site) throw badRequest('Unknown site');
    await getDb().query("UPDATE integrations SET cloud_id = $2, site_url = $3, status = 'connected', settings = settings - 'pendingSites' WHERE id = $1", [integ.id, site.id, site.url]);
    startSync(integ.id, 'full', 'connect');
  }
  await getDb().query('UPDATE integrations SET name = COALESCE($2, name), settings = settings || $3::jsonb WHERE id = $1', [integ.id, input.name ?? null, input.settings ?? {}]);
  await audit(req, { orgId: req.org!.orgId, action: 'integration.updated', targetType: 'integration', targetId: integ.id, metadata: { name: input.name, settings: input.settings } });
  res.status(204).end();
});

integrationsRouter.post('/:id/test', requirePerm('integrations:manage'), async (req, res) => {
  const integ = await getIntegration(req.org!.orgId, uuid.parse(req.params.id));
  try {
    const me = await clientFor(integ).myself();
    res.json({ ok: true, account: me.displayName });
  } catch (err) {
    res.json({ ok: false, error: (err as Error).message });
  }
});

integrationsRouter.post('/:id/sync', requirePerm('sync:run'), rateLimit({ name: 'sync', limit: 6, windowSec: 600 }), async (req, res) => {
  const integ = await getIntegration(req.org!.orgId, uuid.parse(req.params.id));
  const { mode } = body(req, z.object({ mode: z.enum(['full', 'incremental']).optional() }));
  if (integ.status === 'reauth_required') throw conflict('Reconnect Jira before syncing');
  if ((integ as any).sync_status === 'running') throw conflict('A sync is already running');
  await audit(req, { orgId: req.org!.orgId, action: 'integration.sync_started', targetType: 'integration', targetId: integ.id, metadata: { mode } });
  startSync(integ.id, mode, 'manual');
  res.status(202).json({ started: true });
});

integrationsRouter.get('/:id/sync-runs', requirePerm('integrations:read'), async (req, res) => {
  const integ = await getIntegration(req.org!.orgId, uuid.parse(req.params.id));
  const { rows } = await getDb().query('SELECT id, trigger, mode, status, started_at, finished_at, projects, issues_upserted, issues_deleted, api_calls, warnings, error FROM sync_runs WHERE integration_id = $1 ORDER BY started_at DESC LIMIT 30', [integ.id]);
  res.json(rows);
});

integrationsRouter.get('/:id/webhook', requirePerm('integrations:manage'), async (req, res) => {
  const integ = await getIntegration(req.org!.orgId, uuid.parse(req.params.id));
  // For API-token sites a Jira admin adds this webhook by hand (System → WebHooks)
  res.json({ url: `${config.API_URL}/api/v1/webhooks/jira/${integ.id}?secret=${integ.webhook_secret}`, events: ['jira:issue_created', 'jira:issue_updated', 'jira:issue_deleted', 'sprint_started', 'sprint_closed'] });
});

integrationsRouter.delete('/:id', requirePerm('integrations:manage'), async (req, res) => {
  const integ = await getIntegration(req.org!.orgId, uuid.parse(req.params.id));
  if (integ.auth_type === 'oauth' && integ.webhook_ids?.length) {
    await clientFor(integ).deleteWebhooks(integ.webhook_ids).catch(() => {}); // best effort
  }
  await getDb().query('DELETE FROM integrations WHERE id = $1', [integ.id]); // cascades to projects, issues, sprints
  await audit(req, { orgId: req.org!.orgId, action: 'integration.deleted', targetType: 'integration', targetId: integ.id, metadata: { name: integ.name } });
  res.status(204).end();
});

// ---------- OAuth callback (Atlassian redirects the browser here) ----------
export const oauthRouter = Router();
oauthRouter.get('/jira/callback', async (req, res) => {
  const back = (q: string) => res.redirect(`${config.APP_URL}/settings/integrations?${q}`);
  if (req.query.error) return back(`oauth=denied`);
  const state = await verifyJwt<{ orgId: string; userId: string }>(String(req.query.state ?? ''), 'oauth-state');
  if (!state || typeof req.query.code !== 'string') return back('oauth=invalid_state');
  try {
    const perm = await getDb().query(`SELECT r.permissions FROM memberships m JOIN roles r ON r.id = m.role_id WHERE m.org_id = $1 AND m.user_id = $2 AND m.status = 'active'`, [state.orgId, state.userId]);
    if (!perm.rows[0]?.permissions.includes('integrations:manage')) throw forbidden();
    const { tokens, sites } = await exchangeCode(req.query.code);
    if (!sites.length) return back('oauth=no_sites');
    const one = sites.length === 1 ? sites[0] : null;
    const { rows } = await getDb().query(
      `INSERT INTO integrations (org_id, auth_type, name, site_url, cloud_id, credentials_enc, token_expires_at, status, settings, webhook_secret, created_by)
       VALUES ($1, 'oauth', $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        state.orgId,
        one ? one.name : 'Jira (choose a site)',
        one?.url ?? null,
        one?.id ?? null,
        encryptJson({ accessToken: tokens.access_token, refreshToken: tokens.refresh_token }),
        new Date(Date.now() + tokens.expires_in * 1000),
        one ? 'connected' : 'needs_site_selection',
        one ? {} : { pendingSites: sites },
        randomToken(24),
        state.userId,
      ],
    );
    await audit(null, { orgId: state.orgId, action: 'integration.created', targetType: 'integration', targetId: rows[0].id, actorType: 'user', actorId: state.userId, metadata: { type: 'oauth', sites: sites.length } });
    if (one) {
      startSync(rows[0].id, 'full', 'connect');
      registerDynamicWebhooks(rows[0].id).catch(() => {});
    }
    back(one ? 'oauth=connected' : `oauth=choose_site&integration=${rows[0].id}`);
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'oauth callback failed');
    back('oauth=failed');
  }
});

/** OAuth apps can register webhooks through the API. They expire after 30 days, so the scheduler refreshes them. */
export async function registerDynamicWebhooks(integrationId: string) {
  const { rows } = await getDb().query<IntegrationRow>('SELECT * FROM integrations WHERE id = $1', [integrationId]);
  const integ = rows[0];
  if (!integ || integ.auth_type !== 'oauth') return;
  const { rows: projects } = await getDb().query('SELECT key FROM projects WHERE integration_id = $1 AND is_active', [integrationId]);
  const jql = projects.length ? `project in (${projects.map((p) => `"${p.key}"`).join(', ')})` : 'project is not EMPTY';
  const result = await clientFor(integ).registerWebhooks(`${config.API_URL}/api/v1/webhooks/jira/${integrationId}?secret=${integ.webhook_secret}`, jql);
  const ids = result.webhookRegistrationResult.map((r) => r.createdWebhookId).filter(Boolean);
  await getDb().query('UPDATE integrations SET webhook_ids = $2, webhook_refreshed_at = now() WHERE id = $1', [integrationId, JSON.stringify(ids)]);
}

// ---------- Jira webhook receiver ----------
// Verified with either the per-integration secret in the URL or an HMAC signature header.
// We answer 202 immediately and debounce a small incremental sync, so a burst of 500
// edits becomes one sync instead of 500.
export const webhookRouter = Router();
const pending = new Map<string, NodeJS.Timeout>();

webhookRouter.post('/jira/:integrationId', rateLimit({ name: 'webhook', limit: 600, windowSec: 60, key: (r) => String(r.params.integrationId) }), async (req, res) => {
  const id = String(req.params.integrationId);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw notFound('Integration');
  const { rows } = await getDb().query('SELECT id, org_id, webhook_secret FROM integrations WHERE id = $1', [id]);
  const integ = rows[0];
  if (!integ) throw notFound('Integration');
  const sig = req.get('X-Hub-Signature') ?? '';
  const urlSecret = String(req.query.secret ?? '');
  const okSig = sig.startsWith('sha256=') && req.rawBody && safeEqual(sig.slice(7), hmacSha256(integ.webhook_secret, req.rawBody));
  const okSecret = urlSecret && safeEqual(urlSecret, integ.webhook_secret);
  if (!okSig && !okSecret) throw new HttpError(401, 'Invalid webhook signature', 'bad_signature');

  const event = String(req.body?.webhookEvent ?? '');
  const issueId = req.body?.issue?.id ? String(req.body.issue.id) : null;
  if (event === 'jira:issue_deleted' && issueId) {
    const del = await getDb().query('DELETE FROM issues WHERE org_id = $1 AND external_id = $2 RETURNING project_id', [integ.org_id, issueId]);
    for (const r of del.rows) await getDb().query('UPDATE projects SET data_version = data_version + 1 WHERE id = $1', [r.project_id]);
  }
  clearTimeout(pending.get(id));
  pending.set(
    id,
    setTimeout(() => {
      pending.delete(id);
      runSync(id, { mode: 'incremental', trigger: 'webhook' }).catch(() => {});
    }, 5000).unref(),
  );
  res.status(202).json({ received: true });
});
