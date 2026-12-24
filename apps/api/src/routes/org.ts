// Organization administration: settings, members, invitations, custom roles, teams.
// Edge cases handled here:
//  - you can't change your own role or remove yourself as the last owner
//  - you can't grant a role with permissions you don't hold (no privilege escalation)
//  - only owners can promote to owner or touch another owner
//  - a role in use can't be deleted unless members are moved to another role
//  - invitations expire, are single-use, and must be accepted by the invited email
import { Router } from 'express';
import { z } from 'zod';
import { ALL_PERMISSIONS, canGrant, PERMISSION_GROUPS, PERMISSIONS, SYSTEM_ROLES } from '@flowmetric/core';
import { config } from '../config.js';
import { getDb } from '../context.js';
import { audit } from '../lib/audit.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../lib/errors.js';
import { rateLimit } from '../lib/ratelimit.js';
import { body } from '../lib/validate.js';
import { requirePerm, requireUser } from '../middleware/auth.js';

export const orgRouter = Router({ mergeParams: true });
const uuid = z.string().uuid();

// ---------- Organization ----------
orgRouter.get('/', requirePerm('org:read'), async (req, res) => {
  const { rows } = await getDb().query(
    `SELECT o.id, o.name, o.slug, o.settings, o.created_at,
            (SELECT count(*)::int FROM memberships m WHERE m.org_id = o.id) AS member_count,
            (SELECT count(*)::int FROM projects p WHERE p.org_id = o.id AND p.is_active) AS project_count
       FROM organizations o WHERE o.id = $1`,
    [req.org!.orgId],
  );
  res.json({ ...rows[0], myPermissions: req.org!.permissions, myRole: req.org!.roleKey });
});

orgRouter.patch('/', requirePerm('org:update'), async (req, res) => {
  const input = body(req, z.object({ name: z.string().trim().min(2).max(80).optional(), settings: z.object({ defaultRangeDays: z.number().int().min(7).max(365).optional(), sessionTimeoutMin: z.number().int().min(5).max(1440).optional() }).optional() }));
  const { rows } = await getDb().query('UPDATE organizations SET name = COALESCE($2, name), settings = settings || $3::jsonb WHERE id = $1 RETURNING id, name, slug, settings', [req.org!.orgId, input.name ?? null, input.settings ?? {}]);
  await audit(req, { orgId: req.org!.orgId, action: 'org.updated', targetType: 'organization', targetId: req.org!.orgId, metadata: input });
  res.json(rows[0]);
});

orgRouter.delete('/', requirePerm('org:delete'), async (req, res) => {
  const input = body(req, z.object({ confirmName: z.string() }));
  if (input.confirmName !== req.org!.orgName) throw badRequest('Type the organization name exactly to confirm');
  await getDb().query('DELETE FROM organizations WHERE id = $1', [req.org!.orgId]);
  res.status(204).end();
});

// ---------- Permissions catalog (for the role editor) ----------
orgRouter.get('/permissions', requirePerm('roles:read'), (_req, res) => {
  res.json({ permissions: PERMISSIONS, groups: PERMISSION_GROUPS });
});

// ---------- Members ----------
orgRouter.get('/members', requirePerm('members:read'), async (req, res) => {
  const { rows } = await getDb().query(
    `SELECT u.id, u.name, u.email, u.last_login_at, m.status, m.created_at AS joined_at, r.id AS role_id, r.key AS role_key, r.name AS role_name,
            COALESCE((SELECT json_agg(json_build_object('id', t.id, 'name', t.name)) FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = u.id AND tm.org_id = m.org_id), '[]') AS teams
       FROM memberships m JOIN users u ON u.id = m.user_id JOIN roles r ON r.id = m.role_id
      WHERE m.org_id = $1 ORDER BY u.name`,
    [req.org!.orgId],
  );
  res.json(rows);
});

async function roleById(orgId: string, roleId: string) {
  const { rows } = await getDb().query('SELECT id, key, name, permissions, is_system FROM roles WHERE org_id = $1 AND id = $2', [orgId, roleId]);
  if (!rows[0]) throw notFound('Role');
  return rows[0] as { id: string; key: string; name: string; permissions: string[]; is_system: boolean };
}

async function ownerCount(orgId: string) {
  const { rows } = await getDb().query(`SELECT count(*)::int AS n FROM memberships m JOIN roles r ON r.id = m.role_id WHERE m.org_id = $1 AND r.key = 'owner' AND m.status = 'active'`, [orgId]);
  return rows[0].n as number;
}

orgRouter.patch('/members/:userId', requirePerm('members:update'), async (req, res) => {
  const userId = uuid.parse(req.params.userId);
  const input = body(req, z.object({ roleId: uuid.optional(), status: z.enum(['active', 'suspended']).optional() }));
  const orgId = req.org!.orgId;
  if (userId === req.org!.userId) throw forbidden('You cannot change your own role or status');
  const { rows } = await getDb().query('SELECT m.role_id, r.key FROM memberships m JOIN roles r ON r.id = m.role_id WHERE m.org_id = $1 AND m.user_id = $2', [orgId, userId]);
  const current = rows[0];
  if (!current) throw notFound('Member');
  const iAmOwner = req.org!.roleKey === 'owner';
  if (current.key === 'owner' && !iAmOwner) throw forbidden('Only an owner can change another owner');
  if (input.roleId) {
    const role = await roleById(orgId, input.roleId);
    if (role.key === 'owner' && !iAmOwner) throw forbidden('Only an owner can make someone an owner');
    if (!canGrant(req.org!.permissions, role.permissions)) throw forbidden('You cannot grant a role with more permissions than your own');
    if (current.key === 'owner' && role.key !== 'owner' && (await ownerCount(orgId)) <= 1) throw conflict('The organization needs at least one owner');
  }
  if (input.status === 'suspended' && current.key === 'owner' && (await ownerCount(orgId)) <= 1) throw conflict('You cannot suspend the last owner');
  await getDb().query('UPDATE memberships SET role_id = COALESCE($3, role_id), status = COALESCE($4, status) WHERE org_id = $1 AND user_id = $2', [orgId, userId, input.roleId ?? null, input.status ?? null]);
  if (input.status === 'suspended') await getDb().query('UPDATE api_keys SET revoked_at = now() WHERE org_id = $1 AND created_by = $2 AND revoked_at IS NULL', [orgId, userId]);
  await audit(req, { orgId, action: input.roleId ? 'member.role_changed' : 'member.status_changed', targetType: 'user', targetId: userId, metadata: input });
  res.status(204).end();
});

orgRouter.delete('/members/:userId', async (req, res) => {
  const userId = uuid.parse(req.params.userId);
  const orgId = req.org!.orgId;
  const leaving = userId === req.org!.userId; // anyone may leave; removing others needs permission
  if (!leaving && !req.org!.permissions.includes('members:remove')) throw forbidden();
  const { rows } = await getDb().query('SELECT r.key FROM memberships m JOIN roles r ON r.id = m.role_id WHERE m.org_id = $1 AND m.user_id = $2', [orgId, userId]);
  if (!rows[0]) throw notFound('Member');
  if (rows[0].key === 'owner') {
    if (!leaving && req.org!.roleKey !== 'owner') throw forbidden('Only an owner can remove another owner');
    if ((await ownerCount(orgId)) <= 1) throw conflict('The last owner cannot leave. Make someone else an owner first, or delete the organization.');
  }
  await getDb().tx(async (q) => {
    await q.query('DELETE FROM team_members WHERE org_id = $1 AND user_id = $2', [orgId, userId]);
    await q.query('UPDATE api_keys SET revoked_at = now() WHERE org_id = $1 AND created_by = $2 AND revoked_at IS NULL', [orgId, userId]);
    await q.query('DELETE FROM memberships WHERE org_id = $1 AND user_id = $2', [orgId, userId]);
  });
  await audit(req, { orgId, action: leaving ? 'member.left' : 'member.removed', targetType: 'user', targetId: userId });
  res.status(204).end();
});

// ---------- Invitations ----------
orgRouter.get('/invitations', requirePerm('members:invite'), async (req, res) => {
  const { rows } = await getDb().query(
    `SELECT i.id, i.email, i.expires_at, i.created_at, r.name AS role_name, u.name AS invited_by
       FROM invitations i JOIN roles r ON r.id = i.role_id LEFT JOIN users u ON u.id = i.invited_by
      WHERE i.org_id = $1 AND i.accepted_at IS NULL ORDER BY i.created_at DESC`,
    [req.org!.orgId],
  );
  res.json(rows.map((r) => ({ ...r, expired: new Date(r.expires_at) < new Date() })));
});

orgRouter.post('/invitations', requirePerm('members:invite'), rateLimit({ name: 'invite', limit: 30, windowSec: 3600 }), async (req, res) => {
  const input = body(req, z.object({ email: z.string().trim().toLowerCase().email(), roleId: uuid }));
  const orgId = req.org!.orgId;
  const role = await roleById(orgId, input.roleId);
  if (role.key === 'owner' && req.org!.roleKey !== 'owner') throw forbidden('Only an owner can invite an owner');
  if (!canGrant(req.org!.permissions, role.permissions)) throw forbidden('You cannot invite someone with more permissions than your own');
  const member = await getDb().query('SELECT 1 FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 AND lower(u.email) = $2', [orgId, input.email]);
  if (member.rows.length) throw conflict('That person is already a member');
  const token = randomToken(32);
  // Re-inviting replaces any pending invitation for the same email
  await getDb().query('DELETE FROM invitations WHERE org_id = $1 AND lower(email) = $2 AND accepted_at IS NULL', [orgId, input.email]);
  const { rows } = await getDb().query('INSERT INTO invitations (org_id, email, role_id, token_hash, invited_by, expires_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, email, expires_at', [
    orgId,
    input.email,
    role.id,
    sha256(token),
    req.org!.userId,
    new Date(Date.now() + 7 * 864e5),
  ]);
  await audit(req, { orgId, action: 'member.invited', targetType: 'invitation', targetId: rows[0].id, metadata: { email: input.email, role: role.key } });
  // No email provider on the free plan: the admin copies this link and shares it
  res.status(201).json({ ...rows[0], inviteUrl: `${config.APP_URL}/invite/${token}` });
});

orgRouter.delete('/invitations/:id', requirePerm('members:invite'), async (req, res) => {
  const del = await getDb().query('DELETE FROM invitations WHERE org_id = $1 AND id = $2 AND accepted_at IS NULL', [req.org!.orgId, uuid.parse(req.params.id)]);
  if (!del.rowCount) throw notFound('Invitation');
  await audit(req, { orgId: req.org!.orgId, action: 'invitation.revoked', targetType: 'invitation', targetId: String(req.params.id) });
  res.status(204).end();
});

// ---------- Roles ----------
const roleInput = z.object({
  name: z.string().trim().min(2).max(40),
  description: z.string().trim().max(200).default(''),
  permissions: z.array(z.string()).min(1).refine((ps) => ps.every((p) => (ALL_PERMISSIONS as string[]).includes(p)), 'Unknown permission'),
});

orgRouter.get('/roles', requirePerm('roles:read'), async (req, res) => {
  const { rows } = await getDb().query(
    `SELECT r.id, r.key, r.name, r.description, r.permissions, r.is_system, (SELECT count(*)::int FROM memberships m WHERE m.role_id = r.id) AS member_count
       FROM roles r WHERE r.org_id = $1 ORDER BY r.is_system DESC, r.created_at`,
    [req.org!.orgId],
  );
  const rank = (k: string) => (SYSTEM_ROLES as any)[k]?.rank ?? 30;
  res.json(rows.sort((a, b) => rank(b.key) - rank(a.key)));
});

orgRouter.post('/roles', requirePerm('roles:manage'), async (req, res) => {
  const input = body(req, roleInput);
  if (input.permissions.includes('org:delete')) throw badRequest('Only the Owner role can delete the organization');
  if (!canGrant(req.org!.permissions, input.permissions)) throw forbidden('A custom role cannot have permissions you do not have');
  const key = `custom_${randomToken(6).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  const { rows } = await getDb().query('INSERT INTO roles (org_id, key, name, description, permissions) VALUES ($1, $2, $3, $4, $5) RETURNING id, key, name, description, permissions, is_system', [req.org!.orgId, key, input.name, input.description, [...new Set(input.permissions)]]);
  await audit(req, { orgId: req.org!.orgId, action: 'role.created', targetType: 'role', targetId: rows[0].id, metadata: { name: input.name, permissions: input.permissions } });
  res.status(201).json(rows[0]);
});

orgRouter.patch('/roles/:roleId', requirePerm('roles:manage'), async (req, res) => {
  const role = await roleById(req.org!.orgId, uuid.parse(req.params.roleId));
  if (role.is_system) throw forbidden('Built-in roles cannot be edited. Create a custom role instead.');
  const input = body(req, roleInput.partial());
  if (input.permissions?.includes('org:delete')) throw badRequest('Only the Owner role can delete the organization');
  if (input.permissions && !canGrant(req.org!.permissions, input.permissions)) throw forbidden('A custom role cannot have permissions you do not have');
  const { rows } = await getDb().query('UPDATE roles SET name = COALESCE($3, name), description = COALESCE($4, description), permissions = COALESCE($5, permissions) WHERE org_id = $1 AND id = $2 RETURNING id, key, name, description, permissions, is_system', [
    req.org!.orgId,
    role.id,
    input.name ?? null,
    input.description ?? null,
    input.permissions ? [...new Set(input.permissions)] : null,
  ]);
  await audit(req, { orgId: req.org!.orgId, action: 'role.updated', targetType: 'role', targetId: role.id, metadata: input });
  res.json(rows[0]);
});

orgRouter.delete('/roles/:roleId', requirePerm('roles:manage'), async (req, res) => {
  const role = await roleById(req.org!.orgId, uuid.parse(req.params.roleId));
  if (role.is_system) throw forbidden('Built-in roles cannot be deleted');
  const reassignTo = typeof req.query.reassignTo === 'string' ? uuid.parse(req.query.reassignTo) : null;
  const used = await getDb().query('SELECT count(*)::int AS n FROM memberships WHERE role_id = $1', [role.id]);
  if (used.rows[0].n > 0) {
    if (!reassignTo) throw new HttpError(409, `${used.rows[0].n} member(s) have this role. Choose a role to move them to.`, 'role_in_use', { memberCount: used.rows[0].n });
    const target = await roleById(req.org!.orgId, reassignTo);
    if (target.id === role.id) throw badRequest('Pick a different role');
    if (!canGrant(req.org!.permissions, target.permissions)) throw forbidden('You cannot move members to a role with more permissions than your own');
  }
  await getDb().tx(async (q) => {
    if (reassignTo) {
      await q.query('UPDATE memberships SET role_id = $2 WHERE role_id = $1', [role.id, reassignTo]);
      await q.query('UPDATE invitations SET role_id = $2 WHERE role_id = $1', [role.id, reassignTo]);
    }
    await q.query('DELETE FROM invitations WHERE role_id = $1', [role.id]); // only left over when nobody had the role
    await q.query('DELETE FROM roles WHERE id = $1', [role.id]);
  });
  await audit(req, { orgId: req.org!.orgId, action: 'role.deleted', targetType: 'role', targetId: role.id, metadata: { name: role.name, reassignTo } });
  res.status(204).end();
});

// ---------- Teams ----------
orgRouter.get('/teams', requirePerm('teams:read'), async (req, res) => {
  const { rows } = await getDb().query(
    `SELECT t.id, t.name, t.description,
            COALESCE((SELECT json_agg(json_build_object('id', u.id, 'name', u.name, 'email', u.email) ORDER BY u.name) FROM team_members tm JOIN users u ON u.id = tm.user_id WHERE tm.team_id = t.id), '[]') AS members,
            COALESCE((SELECT json_agg(json_build_object('id', p.id, 'key', p.key, 'name', p.name) ORDER BY p.key) FROM projects p WHERE p.team_id = t.id AND p.is_active), '[]') AS projects
       FROM teams t WHERE t.org_id = $1 ORDER BY t.name`,
    [req.org!.orgId],
  );
  res.json(rows);
});

const teamInput = z.object({ name: z.string().trim().min(2).max(60), description: z.string().trim().max(300).default('') });

orgRouter.post('/teams', requirePerm('teams:manage'), async (req, res) => {
  const input = body(req, teamInput);
  const { rows } = await getDb().query('INSERT INTO teams (org_id, name, description) VALUES ($1, $2, $3) RETURNING id, name, description', [req.org!.orgId, input.name, input.description]);
  await audit(req, { orgId: req.org!.orgId, action: 'team.created', targetType: 'team', targetId: rows[0].id, metadata: input });
  res.status(201).json(rows[0]);
});

orgRouter.patch('/teams/:teamId', requirePerm('teams:manage'), async (req, res) => {
  const input = body(req, teamInput.partial());
  const { rows } = await getDb().query('UPDATE teams SET name = COALESCE($3, name), description = COALESCE($4, description) WHERE org_id = $1 AND id = $2 RETURNING id, name, description', [req.org!.orgId, uuid.parse(req.params.teamId), input.name ?? null, input.description ?? null]);
  if (!rows[0]) throw notFound('Team');
  await audit(req, { orgId: req.org!.orgId, action: 'team.updated', targetType: 'team', targetId: rows[0].id, metadata: input });
  res.json(rows[0]);
});

orgRouter.delete('/teams/:teamId', requirePerm('teams:manage'), async (req, res) => {
  const del = await getDb().query('DELETE FROM teams WHERE org_id = $1 AND id = $2', [req.org!.orgId, uuid.parse(req.params.teamId)]);
  if (!del.rowCount) throw notFound('Team');
  await audit(req, { orgId: req.org!.orgId, action: 'team.deleted', targetType: 'team', targetId: String(req.params.teamId) });
  res.status(204).end(); // its projects become visible to everyone (team_id set to NULL)
});

orgRouter.put('/teams/:teamId/members', requirePerm('teams:manage'), async (req, res) => {
  const input = body(req, z.object({ userIds: z.array(uuid).max(500) }));
  const orgId = req.org!.orgId;
  const teamId = uuid.parse(req.params.teamId);
  const team = await getDb().query('SELECT 1 FROM teams WHERE org_id = $1 AND id = $2', [orgId, teamId]);
  if (!team.rows.length) throw notFound('Team');
  // Only members of THIS org can join its teams
  const valid = await getDb().query('SELECT user_id FROM memberships WHERE org_id = $1 AND user_id = ANY($2::uuid[])', [orgId, input.userIds]);
  if (valid.rows.length !== new Set(input.userIds).size) throw badRequest('Every team member must belong to the organization');
  await getDb().tx(async (q) => {
    await q.query('DELETE FROM team_members WHERE team_id = $1', [teamId]);
    for (const u of new Set(input.userIds)) await q.query('INSERT INTO team_members (team_id, user_id, org_id) VALUES ($1, $2, $3)', [teamId, u, orgId]);
  });
  await audit(req, { orgId, action: 'team.members_set', targetType: 'team', targetId: teamId, metadata: { count: input.userIds.length } });
  res.status(204).end();
});

// ---------- Invitation acceptance (not org-scoped: the invitee isn't a member yet) ----------
export const inviteRouter = Router();

inviteRouter.get('/:token', rateLimit({ name: 'invite-view', limit: 30, windowSec: 60, key: (r) => r.ip ?? 'anon' }), async (req, res) => {
  const { rows } = await getDb().query(
    `SELECT i.email, i.expires_at, i.accepted_at, o.name AS org_name, r.name AS role_name, u.name AS invited_by
       FROM invitations i JOIN organizations o ON o.id = i.org_id JOIN roles r ON r.id = i.role_id LEFT JOIN users u ON u.id = i.invited_by
      WHERE i.token_hash = $1`,
    [sha256(String(req.params.token))],
  );
  const inv = rows[0];
  if (!inv) throw notFound('Invitation');
  if (inv.accepted_at) throw new HttpError(410, 'This invitation was already used', 'used');
  if (new Date(inv.expires_at) < new Date()) throw new HttpError(410, 'This invitation has expired. Ask for a new one.', 'expired');
  res.json({ email: inv.email, orgName: inv.org_name, roleName: inv.role_name, invitedBy: inv.invited_by });
});

inviteRouter.post('/:token/accept', requireUser, async (req, res) => {
  const db = getDb();
  const result = await db.tx(async (q) => {
    const { rows } = await q.query('SELECT * FROM invitations WHERE token_hash = $1 FOR UPDATE', [sha256(String(req.params.token))]);
    const inv = rows[0];
    if (!inv) throw notFound('Invitation');
    if (inv.accepted_at) throw new HttpError(410, 'This invitation was already used', 'used');
    if (new Date(inv.expires_at) < new Date()) throw new HttpError(410, 'This invitation has expired. Ask for a new one.', 'expired');
    const me = await q.query('SELECT email, name FROM users WHERE id = $1', [req.principal!.userId]);
    if (me.rows[0].email.toLowerCase() !== inv.email.toLowerCase()) throw forbidden(`This invitation is for ${inv.email}. Sign in with that email to accept it.`);
    const already = await q.query('SELECT 1 FROM memberships WHERE org_id = $1 AND user_id = $2', [inv.org_id, req.principal!.userId]);
    if (!already.rows.length) await q.query('INSERT INTO memberships (org_id, user_id, role_id) VALUES ($1, $2, $3)', [inv.org_id, req.principal!.userId, inv.role_id]);
    await q.query('UPDATE invitations SET accepted_at = now() WHERE id = $1', [inv.id]);
    await audit(req, { orgId: inv.org_id, action: 'member.joined', targetType: 'user', targetId: req.principal!.userId, actorName: me.rows[0].name }, q);
    return { orgId: inv.org_id as string };
  });
  res.json(result);
});

// Create another organization (a user can belong to several)
export const createOrgRouter = Router();
createOrgRouter.post('/', requireUser, rateLimit({ name: 'create-org', limit: 5, windowSec: 3600 }), async (req, res) => {
  const input = body(req, z.object({ name: z.string().trim().min(2).max(80) }));
  const { createOrganization } = await import('../services/orgs.js');
  const org = await getDb().tx(async (q) => (await createOrganization(q, input.name, req.principal!.userId!)).org);
  await audit(req, { orgId: org.id, action: 'org.created', targetType: 'organization', targetId: org.id });
  res.status(201).json(org);
});
