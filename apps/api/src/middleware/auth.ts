// Authentication (who are you?) and authorization (what may you do?).
import type { Request, RequestHandler } from 'express';
import { SYSTEM_ROLES, type Permission } from '@flowmetric/core';
import { getDb } from '../context.js';
import { verifyJwt } from '../lib/tokens.js';
import { sha256 } from '../lib/crypto.js';
import { forbidden, notFound, unauthorized } from '../lib/errors.js';

export const API_KEY_PREFIX = 'fm_live_';

/** Reads a user JWT or an org API key from "Authorization: Bearer ...". */
export const authenticate: RequestHandler = async (req, _res, next) => {
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return next();

  if (token.startsWith(API_KEY_PREFIX)) {
    // Format: fm_live_<prefix>_<secret>. We store only a hash of the whole key.
    const prefix = token.slice(API_KEY_PREFIX.length).split('_')[0];
    const { rows } = await getDb().query(
      `SELECT k.id, k.org_id, k.permissions, k.created_by, k.key_hash, k.expires_at, k.revoked_at
         FROM api_keys k WHERE k.prefix = $1`,
      [prefix],
    );
    const key = rows[0];
    if (!key || key.key_hash !== sha256(token) || key.revoked_at || (key.expires_at && new Date(key.expires_at) < new Date())) {
      throw unauthorized('Invalid or expired API key');
    }
    getDb().query('UPDATE api_keys SET last_used_at = now() WHERE id = $1', [key.id]).catch(() => {});
    req.principal = { type: 'api_key', apiKeyId: key.id, orgId: key.org_id, permissions: key.permissions, createdBy: key.created_by };
    return next();
  }

  const payload = await verifyJwt<{ sub: string; fam: string }>(token, 'access');
  if (!payload?.sub) throw unauthorized('Your session expired, please sign in again');
  req.principal = { type: 'user', userId: payload.sub, familyId: payload.fam };
  next();
};

export const requireUser: RequestHandler = (req, _res, next) => {
  if (req.principal?.type !== 'user') throw unauthorized();
  next();
};

/**
 * Loads the caller's role, permissions and teams for /orgs/:orgId/...
 * Not a member → 404 (we don't reveal that the org exists).
 */
export const loadOrg: RequestHandler = async (req, _res, next) => {
  const orgId = req.params.orgId;
  if (!req.principal) throw unauthorized();
  if (!/^[0-9a-f-]{36}$/i.test(String(orgId))) throw notFound('Organization');
  const db = getDb();

  if (req.principal.type === 'api_key') {
    if (req.principal.orgId !== orgId) throw notFound('Organization');
    // A key can never do more than the person who created it can do TODAY
    const { rows } = await db.query(
      `SELECT r.permissions, o.name AS org_name FROM memberships m JOIN roles r ON r.id = m.role_id JOIN organizations o ON o.id = m.org_id
        WHERE m.org_id = $1 AND m.user_id = $2 AND m.status = 'active'`,
      [orgId, req.principal.createdBy],
    );
    if (!rows[0]) throw unauthorized('This API key belongs to someone who is no longer in the organization');
    const creatorPerms: string[] = rows[0].permissions;
    const permissions = req.principal.permissions.filter((p) => creatorPerms.includes(p));
    req.org = { orgId: String(orgId), orgName: rows[0].org_name, userId: null, actorName: 'API key', roleKey: null, roleRank: 0, permissions, teamIds: [], canSeeAllProjects: permissions.includes('projects:read_all') };
    return next();
  }

  const { rows } = await db.query(
    `SELECT m.status, r.key AS role_key, r.permissions, o.name AS org_name, u.name AS user_name,
            COALESCE((SELECT array_agg(tm.team_id::text) FROM team_members tm WHERE tm.org_id = m.org_id AND tm.user_id = m.user_id), '{}') AS team_ids
       FROM memberships m
       JOIN roles r ON r.id = m.role_id
       JOIN organizations o ON o.id = m.org_id
       JOIN users u ON u.id = m.user_id
      WHERE m.org_id = $1 AND m.user_id = $2`,
    [orgId, req.principal.userId],
  );
  const m = rows[0];
  if (!m) throw notFound('Organization');
  if (m.status !== 'active') throw forbidden('Your access to this organization is suspended');
  const rank = (SYSTEM_ROLES as any)[m.role_key]?.rank ?? 30; // custom roles rank between member and manager
  req.org = {
    orgId: String(orgId),
    orgName: m.org_name,
    userId: req.principal.userId,
    actorName: m.user_name,
    roleKey: m.role_key,
    roleRank: rank,
    permissions: m.permissions,
    teamIds: m.team_ids ?? [],
    canSeeAllProjects: m.permissions.includes('projects:read_all'),
  };
  next();
};

export function can(req: Request, perm: Permission): boolean {
  return !!req.org?.permissions.includes(perm);
}

export function requirePerm(...perms: Permission[]): RequestHandler {
  return (req, _res, next) => {
    if (!req.org) throw unauthorized();
    const missing = perms.filter((p) => !req.org!.permissions.includes(p));
    if (missing.length) throw forbidden(`Missing permission: ${missing.join(', ')}`);
    next();
  };
}

/** SQL fragment + params for "projects this caller may see". */
export function visibleProjectsFilter(req: Request, alias = 'p', startIndex = 2): { sql: string; params: unknown[] } {
  if (req.org!.canSeeAllProjects) return { sql: 'TRUE', params: [] };
  return { sql: `(${alias}.team_id IS NULL OR ${alias}.team_id::text = ANY($${startIndex}::text[]))`, params: [req.org!.teamIds] };
}
