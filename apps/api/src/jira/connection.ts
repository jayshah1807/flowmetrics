// Builds a Jira client for an integration and manages OAuth 2.0 (3LO) tokens.
// Atlassian uses ROTATING refresh tokens: each refresh returns a new one and the
// old one dies. If two servers refreshed at the same time, one would use a dead
// token and the customer would be logged out. So refreshes are serialized with a
// row lock (SELECT ... FOR UPDATE) plus an in-process single-flight.
import { config } from '../config.js';
import { getDb } from '../context.js';
import { decryptJson, encryptJson } from '../lib/crypto.js';
import { HttpError } from '../lib/errors.js';
import { logger } from '../logger.js';
import { JiraClient, type FetchLike } from './client.js';
import { demoJira } from './mock.js';

export interface IntegrationRow {
  id: string;
  org_id: string;
  auth_type: 'demo' | 'api_token' | 'oauth';
  name: string;
  site_url: string | null;
  cloud_id: string | null;
  credentials_enc: string | null;
  token_expires_at: string | null;
  status: string;
  settings: { projectKeys?: string[]; storyPointsField?: string; waitStatuses?: string[] };
  webhook_secret: string;
  webhook_ids: number[];
}

interface OAuthCreds { accessToken: string; refreshToken: string }

const AUTH_BASE = 'https://auth.atlassian.com';
const API_BASE = 'https://api.atlassian.com';
let fetchOverride: FetchLike | null = null;
/** Tests can swap the network for a fake. */
export function setOAuthFetch(f: FetchLike | null) {
  fetchOverride = f;
}
const doFetch: FetchLike = (url, init) => (fetchOverride ?? (globalThis.fetch as unknown as FetchLike))(url, init);

export function oauthConfigured() {
  return !!(config.ATLASSIAN_CLIENT_ID && config.ATLASSIAN_CLIENT_SECRET);
}

export function authorizeUrl(state: string) {
  const p = new URLSearchParams({
    audience: 'api.atlassian.com',
    client_id: config.ATLASSIAN_CLIENT_ID,
    scope: config.ATLASSIAN_SCOPES,
    redirect_uri: `${config.API_URL}/api/v1/oauth/jira/callback`,
    state,
    response_type: 'code',
    prompt: 'consent',
  });
  return `${AUTH_BASE}/authorize?${p}`;
}

async function tokenRequest(body: Record<string, string>) {
  const res = await doFetch(`${AUTH_BASE}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ client_id: config.ATLASSIAN_CLIENT_ID, client_secret: config.ATLASSIAN_CLIENT_SECRET, ...body }),
    signal: AbortSignal.timeout(15_000),
  });
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new HttpError(res.status === 400 || res.status === 403 ? 400 : 502, data.error_description || data.error || 'Atlassian token request failed', data.error || 'oauth_error');
  return data as { access_token: string; refresh_token: string; expires_in: number; scope: string };
}

export async function exchangeCode(code: string) {
  const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: `${config.API_URL}/api/v1/oauth/jira/callback` });
  const resources = await (await doFetch(`${API_BASE}/oauth/token/accessible-resources`, { headers: { Authorization: `Bearer ${t.access_token}`, Accept: 'application/json' } })).json();
  return { tokens: t, sites: (resources as any[]).map((r) => ({ id: r.id as string, url: r.url as string, name: r.name as string })) };
}

const refreshing = new Map<string, Promise<string>>();
const tokenCache = new Map<string, { token: string; exp: number }>();

export async function getAccessToken(integrationId: string, force = false): Promise<string> {
  const c = tokenCache.get(integrationId);
  if (!force && c && c.exp - Date.now() > 60_000) return c.token;
  const running = refreshing.get(integrationId);
  if (running) return running;
  const p = getDb()
    .tx(async (q) => {
      const { rows } = await q.query('SELECT credentials_enc, token_expires_at FROM integrations WHERE id = $1 FOR UPDATE', [integrationId]);
      if (!rows[0]?.credentials_enc) throw new HttpError(400, 'Integration has no credentials', 'reauth_required');
      const creds = decryptJson<OAuthCreds>(rows[0].credentials_enc);
      const exp = rows[0].token_expires_at ? new Date(rows[0].token_expires_at).getTime() : 0;
      if (!force && exp - Date.now() > 60_000) {
        tokenCache.set(integrationId, { token: creds.accessToken, exp });
        return creds.accessToken; // another server already refreshed it
      }
      try {
        const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token: creds.refreshToken });
        const newExp = Date.now() + t.expires_in * 1000;
        await q.query("UPDATE integrations SET credentials_enc = $2, token_expires_at = $3, status = 'connected' WHERE id = $1", [
          integrationId,
          encryptJson({ accessToken: t.access_token, refreshToken: t.refresh_token ?? creds.refreshToken }),
          new Date(newExp),
        ]);
        tokenCache.set(integrationId, { token: t.access_token, exp: newExp });
        return t.access_token;
      } catch (err) {
        logger.warn({ integrationId, err: (err as Error).message }, 'OAuth refresh failed');
        await q.query("UPDATE integrations SET status = 'reauth_required', last_error = $2 WHERE id = $1", [integrationId, 'Jira access expired or was revoked. Please reconnect.']);
        throw new HttpError(401, 'Jira access expired. An admin needs to reconnect Jira.', 'reauth_required');
      }
    })
    .finally(() => refreshing.delete(integrationId));
  refreshing.set(integrationId, p);
  return p;
}

export function clientFor(integration: IntegrationRow): JiraClient {
  if (integration.auth_type === 'demo') {
    return new JiraClient({ baseUrl: 'https://demo.atlassian.net', auth: { kind: 'basic', email: 'demo', apiToken: 'demo' }, fetch: demoJira().fetch, baseDelayMs: 10 });
  }
  if (integration.auth_type === 'api_token') {
    const creds = decryptJson<{ email: string; apiToken: string }>(integration.credentials_enc!);
    return new JiraClient({ baseUrl: integration.site_url!, auth: { kind: 'basic', ...creds } });
  }
  return new JiraClient({
    baseUrl: `${API_BASE}/ex/jira/${integration.cloud_id}`,
    auth: {
      kind: 'bearer',
      getToken: () => getAccessToken(integration.id),
      onUnauthorized: async () => {
        await getAccessToken(integration.id, true);
      },
    },
  });
}
