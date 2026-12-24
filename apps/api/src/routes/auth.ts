// Sign-up, sign-in, token refresh (rotating, with reuse detection), sign-out.
//  - Access token: 15-minute JWT, kept in memory by the browser (not localStorage).
//  - Refresh token: random 384-bit value in an httpOnly, SameSite=Strict cookie. Stored hashed.
//    Every refresh replaces it. If an OLD token is ever used again, someone stole it:
//    we revoke the whole token family and force a new sign-in.
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { config, isProd } from '../config.js';
import { getDb } from '../context.js';
import { DUMMY_HASH, hashPassword, randomToken, sha256, verifyPassword } from '../lib/crypto.js';
import { badRequest, conflict, HttpError, unauthorized } from '../lib/errors.js';
import { rateLimit } from '../lib/ratelimit.js';
import { signAccessToken } from '../lib/tokens.js';
import { body } from '../lib/validate.js';
import { requireUser } from '../middleware/auth.js';
import { audit } from '../lib/audit.js';
import { createOrganization } from '../services/orgs.js';

export const authRouter = Router();
const COOKIE = 'fm_rt';
/** Security events go to every organization the user belongs to, so each org's admins can see them. */
async function auditUserEvent(req: Request, userId: string, action: string, metadata: Record<string, unknown> = {}) {
  const { rows } = await getDb().query("SELECT m.org_id, u.name FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.user_id = $1", [userId]);
  await Promise.all(rows.map((r) => audit(req, { orgId: r.org_id, action, targetType: 'user', targetId: userId, actorType: 'user', actorId: userId, actorName: r.name, metadata })));
}

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

export const passwordSchema = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(128)
  .refine((p) => /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p), 'Use upper and lower case letters and a number');

const emailSchema = z.string().trim().toLowerCase().email('Enter a valid email').max(254);

/** Custom header: browsers can't send it cross-site without a CORS preflight, so it blocks CSRF. */
function requireCsrfHeader(req: Request) {
  if (req.get('X-Requested-With') !== 'flowmetric') throw new HttpError(403, 'Missing CSRF header', 'csrf');
}

async function issueSession(req: Request, res: Response, userId: string, familyId?: string) {
  const fam = familyId ?? crypto.randomUUID();
  const token = randomToken(48);
  const expires = new Date(Date.now() + config.REFRESH_TOKEN_TTL_DAYS * 864e5);
  await getDb().query('INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at, user_agent, ip) VALUES ($1, $2, $3, $4, $5, $6)', [
    userId,
    fam,
    sha256(token),
    expires,
    (req.get('user-agent') ?? '').slice(0, 300),
    req.ip ?? null,
  ]);
  res.cookie(COOKIE, token, { httpOnly: true, secure: isProd, sameSite: 'strict', path: '/api/v1/auth', expires });
  return { accessToken: await signAccessToken(userId, fam), expiresIn: config.ACCESS_TOKEN_TTL_MIN * 60 };
}

async function meFor(userId: string) {
  const db = getDb();
  const { rows: users } = await db.query('SELECT id, email, name, created_at FROM users WHERE id = $1', [userId]);
  if (!users[0]) throw unauthorized();
  const { rows: orgs } = await db.query(
    `SELECT o.id, o.name, o.slug, r.key AS role_key, r.name AS role_name, r.permissions, m.status
       FROM memberships m JOIN organizations o ON o.id = m.org_id JOIN roles r ON r.id = m.role_id
      WHERE m.user_id = $1 ORDER BY o.name`,
    [userId],
  );
  return { user: users[0], organizations: orgs };
}

const authLimiter = rateLimit({ name: 'auth', limit: 10, windowSec: 60, key: (req) => `${req.ip}:${String(req.body?.email ?? '').toLowerCase()}` });

authRouter.post('/register', rateLimit({ name: 'register', limit: 5, windowSec: 600, key: (r) => r.ip ?? 'anon' }), async (req, res) => {
  const input = body(req, z.object({ name: z.string().trim().min(1).max(100), email: emailSchema, password: passwordSchema, organizationName: z.string().trim().min(2).max(80).optional(), inviteToken: z.string().optional() }));
  if (!input.organizationName && !input.inviteToken) throw badRequest('Give your organization a name, or join with an invitation');
  const db = getDb();
  const userId = await db.tx(async (q) => {
    const exists = await q.query('SELECT 1 FROM users WHERE lower(email) = $1', [input.email]);
    if (exists.rows.length) throw conflict('An account with this email already exists. Sign in instead.');
    const { rows } = await q.query<{ id: string }>('INSERT INTO users (email, name, password_hash) VALUES ($1, $2, $3) RETURNING id', [input.email, input.name, await hashPassword(input.password)]);
    if (input.organizationName) {
      const { org } = await createOrganization(q, input.organizationName, rows[0].id);
      await audit(req, { orgId: org.id, action: 'org.created', targetType: 'organization', targetId: org.id, actorType: 'user', actorId: rows[0].id, actorName: input.name }, q);
    }
    return rows[0].id;
  });
  const session = await issueSession(req, res, userId);
  res.status(201).json({ ...session, ...(await meFor(userId)) });
});

authRouter.post('/login', authLimiter, async (req, res) => {
  const input = body(req, z.object({ email: emailSchema, password: z.string().min(1).max(128) }));
  const db = getDb();
  const { rows } = await db.query('SELECT id, password_hash, failed_logins, locked_until FROM users WHERE lower(email) = $1', [input.email]);
  const user = rows[0];
  if (user?.locked_until && new Date(user.locked_until) > new Date()) {
    throw new HttpError(423, `Too many failed attempts. Try again after ${new Date(user.locked_until).toISOString()}.`, 'locked');
  }
  const ok = await verifyPassword(input.password, user?.password_hash ?? DUMMY_HASH); // same timing either way
  if (!user || !ok) {
    if (user) {
      const failed = user.failed_logins + 1;
      await db.query('UPDATE users SET failed_logins = $2, locked_until = $3 WHERE id = $1', [user.id, failed >= MAX_FAILED ? 0 : failed, failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null]);
      await auditUserEvent(req, user.id, failed >= MAX_FAILED ? 'user.locked_out' : 'user.login_failed', { attempt: failed });
    }
    throw unauthorized('Wrong email or password');
  }
  await db.query('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [user.id]);
  const session = await issueSession(req, res, user.id);
  await auditUserEvent(req, user.id, 'user.login');
  res.json({ ...session, ...(await meFor(user.id)) });
});

authRouter.post('/refresh', async (req, res) => {
  requireCsrfHeader(req);
  const token = req.cookies?.[COOKIE];
  if (!token) return res.status(204).end(); // simply not signed in: a normal state, not an error
  const db = getDb();
  const { rows } = await db.query('SELECT id, user_id, family_id, expires_at, used_at, revoked_at FROM refresh_tokens WHERE token_hash = $1', [sha256(token)]);
  const rt = rows[0];
  if (!rt) throw unauthorized('Session not found');
  if (rt.used_at || rt.revoked_at) {
    // Reuse of a rotated token = likely theft. Kill the whole family.
    await db.query('UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL', [rt.family_id]);
    res.clearCookie(COOKIE, { path: '/api/v1/auth' });
    throw unauthorized('Session expired, please sign in again');
  }
  if (new Date(rt.expires_at) < new Date()) throw unauthorized('Session expired, please sign in again');
  // Mark used only if nobody else did in the meantime (two tabs refreshing at once)
  const claimed = await db.query('UPDATE refresh_tokens SET used_at = now() WHERE id = $1 AND used_at IS NULL RETURNING id', [rt.id]);
  if (!claimed.rows.length) throw unauthorized('Session already refreshed, please retry');
  const session = await issueSession(req, res, rt.user_id, rt.family_id);
  res.json({ ...session, ...(await meFor(rt.user_id)) });
});

authRouter.post('/logout', async (req, res) => {
  requireCsrfHeader(req);
  const token = req.cookies?.[COOKIE];
  if (token) {
    const { rows } = await getDb().query('SELECT family_id FROM refresh_tokens WHERE token_hash = $1', [sha256(token)]);
    if (rows[0]) await getDb().query('UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL', [rows[0].family_id]);
  }
  res.clearCookie(COOKIE, { path: '/api/v1/auth' });
  res.status(204).end();
});

authRouter.get('/me', requireUser, async (req, res) => {
  res.json(await meFor(req.principal!.userId!));
});

authRouter.get('/sessions', requireUser, async (req, res) => {
  const { rows } = await getDb().query(
    `SELECT DISTINCT ON (family_id) family_id AS id, user_agent, ip, created_at FROM refresh_tokens
      WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY family_id, created_at DESC`,
    [req.principal!.userId],
  );
  res.json(rows.map((r) => ({ ...r, current: r.id === (req.principal as any).familyId })));
});

/** Sign out everywhere (e.g. lost laptop). */
authRouter.post('/logout-all', requireUser, async (req, res) => {
  requireCsrfHeader(req);
  await getDb().query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [req.principal!.userId]);
  res.clearCookie(COOKIE, { path: '/api/v1/auth' });
  await auditUserEvent(req, req.principal!.userId!, 'user.logout_all');
  res.status(204).end();
});

authRouter.post('/password', requireUser, authLimiter, async (req, res) => {
  requireCsrfHeader(req);
  const input = body(req, z.object({ currentPassword: z.string().min(1), newPassword: passwordSchema }));
  const db = getDb();
  const { rows } = await db.query('SELECT password_hash FROM users WHERE id = $1', [req.principal!.userId]);
  if (!rows[0] || !(await verifyPassword(input.currentPassword, rows[0].password_hash))) throw unauthorized('Current password is wrong');
  if (input.currentPassword === input.newPassword) throw badRequest('Choose a different password');
  await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [req.principal!.userId, await hashPassword(input.newPassword)]);
  // Changing a password signs out every other device
  await db.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND family_id <> $2 AND revoked_at IS NULL', [req.principal!.userId, (req.principal as any).familyId]);
  await auditUserEvent(req, req.principal!.userId!, 'user.password_changed');
  res.status(204).end();
});

export { meFor };
