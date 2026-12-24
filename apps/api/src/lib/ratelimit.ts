import { config } from '../config.js';
// Fixed-window rate limiter. Memory by default; Redis (shared across instances) when configured.
import type { Request, RequestHandler } from 'express';
import { getRedis } from './cache.js';

const memory = new Map<string, { count: number; reset: number }>();
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of memory) if (v.reset < now) memory.delete(k);
}, 60_000).unref();

async function hit(key: string, windowSec: number): Promise<{ count: number; reset: number }> {
  const redis = getRedis() as any;
  const now = Date.now();
  if (redis) {
    try {
      const k = `rl:${key}:${Math.floor(now / (windowSec * 1000))}`;
      const count = await redis.incr(k);
      if (count === 1) await redis.expire(k, windowSec);
      return { count, reset: (Math.floor(now / (windowSec * 1000)) + 1) * windowSec * 1000 };
    } catch {
      /* fall back to memory */
    }
  }
  const cur = memory.get(key);
  if (!cur || cur.reset < now) {
    const fresh = { count: 1, reset: now + windowSec * 1000 };
    memory.set(key, fresh);
    return fresh;
  }
  cur.count++;
  return cur;
}

export function rateLimit(opts: { name: string; limit: number; windowSec: number; key?: (req: Request) => string }): RequestHandler {
  // RATE_LIMIT_SCALE lets a load test from one machine (one IP) through; never raise it in normal production
  const limit = Math.round(opts.limit * config.RATE_LIMIT_SCALE);
  opts = { ...opts, limit };
  return async (req, res, next) => {
    const who = opts.key ? opts.key(req) : req.principal?.userId ?? req.principal?.apiKeyId ?? req.ip ?? 'anon';
    const { count, reset } = await hit(`${opts.name}:${who}`, opts.windowSec);
    res.setHeader('RateLimit-Limit', String(opts.limit));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, opts.limit - count)));
    res.setHeader('RateLimit-Reset', String(Math.ceil((reset - Date.now()) / 1000)));
    if (count > opts.limit) {
      res.setHeader('Retry-After', String(Math.ceil((reset - Date.now()) / 1000)));
      return res.status(429).json({ error: { code: 'rate_limited', message: 'Too many requests, please slow down' } });
    }
    next();
  };
}

export function resetRateLimits() {
  memory.clear();
}
