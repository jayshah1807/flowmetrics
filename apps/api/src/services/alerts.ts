// Alert rules: "tell me when X crosses Y". Evaluated after every sync.
// Delivery: in-app notifications (+ live push), Slack incoming webhooks, generic HTTPS webhooks.
import type { ProjectAnalysis } from '@flowmetric/core';
import { getDb } from '../context.js';
import { publish } from '../lib/bus.js';
import { config } from '../config.js';
import { hmacSha256 } from '../lib/crypto.js';
import { assertSafeOutboundUrl } from '../lib/net.js';
import { logger } from '../logger.js';
import { analysisFor, type ProjectRow } from './metrics.js';

export const ALERT_METRICS = {
  health_score: { label: 'Overall health score', unit: '', get: (a: ProjectAnalysis) => a.health.score },
  backlog_score: { label: 'Backlog health score', unit: '', get: (a: ProjectAnalysis) => a.backlog.score },
  sprint_completion_pct: { label: 'Active sprint completion %', unit: '%', get: (a: ProjectAnalysis) => a.activeSprint?.completionPct ?? null },
  scope_change_pct: { label: 'Active sprint scope change %', unit: '%', get: (a: ProjectAnalysis) => a.activeSprint?.scopeChangePct ?? null },
  aging_at_risk: { label: 'Aging items at risk', unit: '', get: (a: ProjectAnalysis) => a.flow.aging.filter((x) => x.risk === 'at_risk').length },
  cycle_time_p85: { label: 'Cycle time P85 (days)', unit: 'd', get: (a: ProjectAnalysis) => a.flow.cycleTime.p85 },
  open_bugs: { label: 'Open bugs', unit: '', get: (a: ProjectAnalysis) => a.bugs.openBugs },
  overloaded_people: { label: 'People over WIP limit', unit: '', get: (a: ProjectAnalysis) => a.workload.filter((w) => w.overloaded).length },
} as const;
export type AlertMetric = keyof typeof ALERT_METRICS;

export interface AlertRule {
  id: string;
  org_id: string;
  name: string;
  project_id: string | null;
  metric: AlertMetric;
  operator: 'lt' | 'gt';
  threshold: number;
  severity: 'info' | 'warning' | 'critical';
  channels: { inApp?: boolean; slackWebhookUrl?: string; webhookUrl?: string };
  enabled: boolean;
  cooldown_minutes: number;
  last_triggered_at: string | null;
}

export function breached(value: number | null, rule: Pick<AlertRule, 'operator' | 'threshold'>): boolean {
  if (value === null || value === undefined) return false;
  return rule.operator === 'lt' ? value < Number(rule.threshold) : value > Number(rule.threshold);
}

/** Per-organization secret for signing outgoing alert webhooks (derived, so nothing extra to store or leak). */
export function webhookSigningSecret(orgId: string) {
  return 'whsec_' + hmacSha256(config.ENCRYPTION_KEY, `alert-webhook:${orgId}`).slice(0, 40);
}

/** Receivers verify: hex(HMAC-SHA256(secret, `${timestamp}.${rawBody}`)) === X-Flowmetric-Signature, and reject old timestamps. */
export function signWebhook(orgId: string, body: string, timestamp = Math.floor(Date.now() / 1000)) {
  return { timestamp: String(timestamp), signature: `sha256=${hmacSha256(webhookSigningSecret(orgId), `${timestamp}.${body}`)}` };
}

async function deliver(orgId: string, rule: AlertRule, project: ProjectRow, value: number) {
  const db = getDb();
  const m = ALERT_METRICS[rule.metric];
  const title = `${rule.name}: ${project.key}`;
  const body = `${m.label} is ${value}${m.unit} (${rule.operator === 'lt' ? 'below' : 'above'} ${rule.threshold}${m.unit}).`;
  const link = `/projects/${project.id}`;

  if (rule.channels.inApp !== false) {
    // Notify active members who can read alerts AND can see this project
    const { rows } = await db.query<{ user_id: string }>(
      `SELECT m.user_id FROM memberships m JOIN roles r ON r.id = m.role_id
        WHERE m.org_id = $1 AND m.status = 'active' AND 'alerts:read' = ANY(r.permissions)
          AND ($2::uuid IS NULL OR 'projects:read_all' = ANY(r.permissions)
               OR EXISTS (SELECT 1 FROM team_members tm WHERE tm.team_id = $2 AND tm.user_id = m.user_id))`,
      [orgId, project.team_id],
    );
    for (const r of rows) {
      await db.query('INSERT INTO notifications (org_id, user_id, severity, title, body, link) VALUES ($1, $2, $3, $4, $5, $6)', [orgId, r.user_id, rule.severity, title, body, link]);
      publish({ orgId, userId: r.user_id, type: 'notification', data: { title, body, severity: rule.severity, link } });
    }
  }
  const post = async (url: string, payload: unknown, allow?: RegExp, signed = false) => {
    try {
      const safe = await assertSafeOutboundUrl(url, allow);
      const raw = JSON.stringify(payload);
      const headers: Record<string, string> = { 'Content-Type': 'application/json', 'User-Agent': 'Flowmetric-Webhooks/1.0' };
      if (signed) {
        const sig = signWebhook(orgId, raw);
        headers['X-Flowmetric-Timestamp'] = sig.timestamp;
        headers['X-Flowmetric-Signature'] = sig.signature;
      }
      await fetch(safe, { method: 'POST', headers, body: raw, redirect: 'error', signal: AbortSignal.timeout(10_000) });
    } catch (err) {
      logger.warn({ ruleId: rule.id, err: (err as Error).message }, 'alert delivery failed');
    }
  };
  if (rule.channels.slackWebhookUrl) await post(rule.channels.slackWebhookUrl, { text: `*${title}*\n${body}` }, /^hooks\.slack\.com$/);
  if (rule.channels.webhookUrl) await post(rule.channels.webhookUrl, { event: 'alert.triggered', rule: { id: rule.id, name: rule.name, metric: rule.metric }, project: { id: project.id, key: project.key }, value, severity: rule.severity, at: new Date().toISOString() }, undefined, true);
}

/** Check every enabled rule for the org. Respects cooldowns so people aren't spammed. */
export async function evaluateAlerts(orgId: string, opts: { onlyRuleId?: string; ignoreCooldown?: boolean } = {}) {
  const db = getDb();
  const { rows: rules } = await db.query<AlertRule>(`SELECT * FROM alert_rules WHERE org_id = $1 AND enabled ${opts.onlyRuleId ? 'AND id = $2' : ''}`, opts.onlyRuleId ? [orgId, opts.onlyRuleId] : [orgId]);
  if (!rules.length) return [];
  const { rows: projects } = await db.query<ProjectRow>(
    'SELECT p.*, t.name AS team_name FROM projects p LEFT JOIN teams t ON t.id = p.team_id WHERE p.org_id = $1 AND p.is_active',
    [orgId],
  );
  const results: { ruleId: string; projectKey: string; value: number | null; triggered: boolean }[] = [];
  for (const rule of rules) {
    const cooling = !opts.ignoreCooldown && rule.last_triggered_at && Date.now() - new Date(rule.last_triggered_at).getTime() < rule.cooldown_minutes * 60_000;
    let fired = false;
    for (const p of projects.filter((x) => !rule.project_id || x.id === rule.project_id)) {
      const a = await analysisFor(p);
      const value = ALERT_METRICS[rule.metric]?.get(a) ?? null;
      const hit = breached(value, rule);
      results.push({ ruleId: rule.id, projectKey: p.key, value, triggered: hit && !cooling });
      if (hit && !cooling) {
        await deliver(orgId, rule, p, value!);
        fired = true;
      }
    }
    if (fired) await db.query('UPDATE alert_rules SET last_triggered_at = now() WHERE id = $1', [rule.id]);
  }
  return results;
}
