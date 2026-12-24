// Secrets handling:
//  - Jira tokens are ENCRYPTED (AES-256-GCM) because we must read them back.
//  - Refresh tokens, API keys and invite tokens are HASHED (SHA-256) because we only compare them.
//  - Passwords are hashed with bcrypt (slow on purpose, salted).
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import { config } from '../config.js';

const key = Buffer.from(config.ENCRYPTION_KEY, 'base64');
if (key.length !== 32) throw new Error('ENCRYPTION_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)');

export function encrypt(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${enc.toString('base64')}`;
}

export function decrypt(payload: string): string {
  const [v, iv, tag, data] = payload.split(':');
  if (v !== 'v1' || !iv || !tag || !data) throw new Error('Unknown secret format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

export const encryptJson = (obj: unknown) => encrypt(JSON.stringify(obj));
export const decryptJson = <T>(payload: string): T => JSON.parse(decrypt(payload)) as T;

export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}

export function hmacSha256(secret: string, body: string | Buffer): string {
  return crypto.createHmac('sha256', secret).update(body).digest('hex');
}

const BCRYPT_ROUNDS = config.NODE_ENV === 'test' ? 4 : 11;
export const hashPassword = (pw: string) => bcrypt.hash(pw, BCRYPT_ROUNDS);
export const verifyPassword = (pw: string, hash: string) => bcrypt.compare(pw, hash);
// Used when the email doesn't exist, so a login takes the same time either way (no user enumeration)
export const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 4);
