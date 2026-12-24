import { SYSTEM_ROLES, type SystemRoleKey } from '@flowmetric/core';
import type { Queryable } from '../db/index.js';
import { randomToken } from '../lib/crypto.js';

export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/[\s_-]+/g, '-')
      .slice(0, 40) || 'org'
  );
}

/** Creates an org with the five built-in roles, and makes `ownerId` its Owner. */
export async function createOrganization(q: Queryable, name: string, ownerId: string) {
  let slug = slugify(name);
  const taken = await q.query('SELECT 1 FROM organizations WHERE slug = $1', [slug]);
  if (taken.rows.length) slug = `${slug}-${randomToken(3).toLowerCase().replace(/[^a-z0-9]/g, '')}`;
  const { rows } = await q.query<{ id: string; name: string; slug: string }>('INSERT INTO organizations (name, slug) VALUES ($1, $2) RETURNING id, name, slug', [name.trim(), slug]);
  const org = rows[0];
  const roleIds: Record<string, string> = {};
  for (const [key, r] of Object.entries(SYSTEM_ROLES)) {
    const res = await q.query<{ id: string }>('INSERT INTO roles (org_id, key, name, description, permissions, is_system) VALUES ($1, $2, $3, $4, $5, true) RETURNING id', [org.id, key, r.name, r.description, r.permissions]);
    roleIds[key] = res.rows[0].id;
  }
  await q.query('INSERT INTO memberships (org_id, user_id, role_id) VALUES ($1, $2, $3)', [org.id, ownerId, roleIds.owner]);
  return { org, roleIds: roleIds as Record<SystemRoleKey, string> };
}
