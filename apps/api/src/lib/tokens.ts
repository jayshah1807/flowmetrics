// Short-lived signed JWTs: access tokens (15 min), SSE tickets (60 s), OAuth state (10 min).
import { SignJWT, jwtVerify } from 'jose';
import { config } from '../config.js';

const secret = new TextEncoder().encode(config.JWT_SECRET);
const ISSUER = 'flowmetric';

export async function signJwt(payload: Record<string, unknown>, opts: { audience: string; expiresIn: string }): Promise<string> {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ISSUER)
    .setAudience(opts.audience)
    .setIssuedAt()
    .setExpirationTime(opts.expiresIn)
    .sign(secret);
}

export async function verifyJwt<T = Record<string, unknown>>(token: string, audience: string): Promise<T | null> {
  try {
    const { payload } = await jwtVerify(token, secret, { issuer: ISSUER, audience });
    return payload as T;
  } catch {
    return null;
  }
}

export const signAccessToken = (userId: string, familyId: string) =>
  signJwt({ sub: userId, fam: familyId }, { audience: 'access', expiresIn: `${config.ACCESS_TOKEN_TTL_MIN}m` });
