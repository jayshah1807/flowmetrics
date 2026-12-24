// Seeds a ready-to-explore demo: one organization, five users (one per role),
// three teams owning the six synthetic Jira projects, alert rules, and a first sync.
import { getDb } from '../context.js';
import { hashPassword, randomToken } from '../lib/crypto.js';
import { runSync } from '../jira/sync.js';
import { logger } from '../logger.js';
import { createOrganization } from './orgs.js';

export const DEMO_PASSWORD = 'Demo@12345';
export const DEMO_USERS = [
  { email: 'owner@flowmetric.dev', name: 'Olivia Owner', role: 'owner', team: null },
  { email: 'admin@flowmetric.dev', name: 'Aiden Admin', role: 'admin', team: null },
  { email: 'manager@flowmetric.dev', name: 'Maya Manager', role: 'manager', team: 'Core Platform' },
  { email: 'member@flowmetric.dev', name: 'Marco Member', role: 'member', team: 'Experience' },
  { email: 'viewer@flowmetric.dev', name: 'Vera Viewer', role: 'viewer', team: 'Data & Reliability' },
] as const;

const TEAM_PROJECTS: Record<string, string[]> = {
  'Core Platform': ['PLAT', 'API'],
  Experience: ['WEB', 'MOB'],
  'Data & Reliability': ['DATA', 'OPS'],
};

export async function seedDemo(): Promise<{ orgId: string } | null> {
  const db = getDb();
  const exists = await db.query("SELECT 1 FROM users WHERE lower(email) = 'owner@flowmetric.dev'");
  if (exists.rows.length) return null;
  logger.info('seeding demo organization');
  const hash = await hashPassword(DEMO_PASSWORD);

  const seeded = await db.tx(async (q) => {
    // Several API replicas may boot at once: only one seeds, the others see the users and stop
    await q.query('SELECT pg_advisory_xact_lock(727274)');
    if ((await q.query("SELECT 1 FROM users WHERE lower(email) = 'owner@flowmetric.dev'")).rows.length) return null;
    const ids: Record<string, string> = {};
    for (const u of DEMO_USERS) {
      const r = await q.query<{ id: string }>('INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id', [u.email, u.name, hash]);
      ids[u.email] = r.rows[0].id;
    }
    const { org, roleIds } = await createOrganization(q, 'Acme Corp (Demo)', ids['owner@flowmetric.dev']);
    for (const u of DEMO_USERS.slice(1)) await q.query('INSERT INTO memberships (org_id, user_id, role_id) VALUES ($1, $2, $3)', [org.id, ids[u.email], roleIds[u.role]]);
    const teamIds: Record<string, string> = {};
    for (const name of Object.keys(TEAM_PROJECTS)) {
      const t = await q.query<{ id: string }>('INSERT INTO teams (org_id, name, description) VALUES ($1, $2, $3) RETURNING id', [org.id, name, `Owns ${TEAM_PROJECTS[name].join(' and ')}`]);
      teamIds[name] = t.rows[0].id;
    }
    for (const u of DEMO_USERS) if (u.team) await q.query('INSERT INTO team_members (team_id, user_id, org_id) VALUES ($1, $2, $3)', [teamIds[u.team], ids[u.email], org.id]);
    const integ = await q.query<{ id: string }>(
      "INSERT INTO integrations (org_id, auth_type, name, site_url, status, webhook_secret, created_by) VALUES ($1, 'demo', 'Demo Jira (synthetic data)', 'https://demo-flowmetric.atlassian.net', 'pending', $2, $3) RETURNING id",
      [org.id, randomToken(24), ids['owner@flowmetric.dev']],
    );
    await q.query(
      `INSERT INTO alert_rules (org_id, name, metric, operator, threshold, severity, created_by) VALUES
        ($1, 'Health dropped', 'health_score', 'lt', 70, 'warning', $2),
        ($1, 'Sprint scope creep', 'scope_change_pct', 'gt', 25, 'warning', $2),
        ($1, 'Too many aging items', 'aging_at_risk', 'gt', 3, 'critical', $2)`,
      [org.id, ids['owner@flowmetric.dev']],
    );
    return { orgId: org.id, integrationId: integ.rows[0].id, teamIds };
  });
  if (!seeded) return null;
  const { orgId, integrationId } = seeded;

  await runSync(integrationId, { mode: 'full', trigger: 'seed' });
  // Give each project to its team so RBAC scoping is visible in the demo
  for (const [team, keys] of Object.entries(TEAM_PROJECTS)) {
    await db.query('UPDATE projects p SET team_id = t.id FROM teams t WHERE t.org_id = $1 AND t.name = $2 AND p.org_id = $1 AND p.key = ANY($3::text[])', [orgId, team, keys]);
  }
  await db.query(`INSERT INTO audit_logs (org_id, actor_type, actor_name, action, metadata) VALUES ($1, 'system', 'Flowmetric', 'org.seeded', '{"demo": true}')`, [orgId]);
  logger.info({ orgId }, 'demo ready');
  return { orgId };
}
