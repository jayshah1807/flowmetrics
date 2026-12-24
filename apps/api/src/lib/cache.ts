// Two-level cache for expensive metric calculations.
//  - L1: in-process LRU (fast, per instance)
//  - L2: Redis when REDIS_URL is set (shared by every instance behind the load balancer)
// Plus "single flight": if 500 users open the same dashboard at once, we compute it ONCE.
import { config } from '../config.js';
import { logger } from '../logger.js';

class LRU<V> {
  private map = new Map<string, { v: V; exp: number }>();
  constructor(private max: number) {}
  get(k: string): V | undefined {
    const hit = this.map.get(k);
    if (!hit) return undefined;
    if (Date.now() > hit.exp) {
      this.map.delete(k);
      return undefined;
    }
    this.map.delete(k); // move to the end = most recently used
    this.map.set(k, hit);
    return hit.v;
  }
  set(k: string, v: V, ttlMs: number) {
    if (this.map.has(k)) this.map.delete(k);
    this.map.set(k, { v, exp: Date.now() + ttlMs });
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }
  delPrefix(prefix: string) {
    for (const k of this.map.keys()) if (k.startsWith(prefix)) this.map.delete(k);
  }
  get size() {
    return this.map.size;
  }
}

type RedisLike = { get(k: string): Promise<string | null>; set(k: string, v: string, mode: 'EX', s: number): Promise<unknown>; quit(): Promise<unknown> };
let redis: RedisLike | null = null;

export async function initRedis(): Promise<RedisLike | null> {
  if (!config.REDIS_URL || redis) return redis;
  const { default: Redis } = await import('ioredis');
  const r = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: false, enableOfflineQueue: false });
  r.on('error', (err) => logger.warn({ err: err.message }, 'redis error (cache falls back to memory)'));
  redis = r as unknown as RedisLike;
  return redis;
}

export function getRedis() {
  return redis;
}

const l1 = new LRU<unknown>(800);
const inflight = new Map<string, Promise<unknown>>();
export const cacheStats = { hits: 0, misses: 0 };

export async function cached<T>(key: string, ttlSec: number, compute: () => Promise<T> | T): Promise<T> {
  const local = l1.get(key);
  if (local !== undefined) {
    cacheStats.hits++;
    return local as T;
  }
  const running = inflight.get(key);
  if (running) return running as Promise<T>;

  const p = (async () => {
    if (redis) {
      try {
        const remote = await redis.get(key);
        if (remote) {
          const v = JSON.parse(remote) as T;
          l1.set(key, v, Math.min(ttlSec, 30) * 1000);
          cacheStats.hits++;
          return v;
        }
      } catch {
        /* Redis down: just compute */
      }
    }
    cacheStats.misses++;
    const v = await compute();
    l1.set(key, v, ttlSec * 1000);
    if (redis) redis.set(key, JSON.stringify(v), 'EX', ttlSec).catch(() => {});
    return v;
  })();
  inflight.set(key, p);
  try {
    return await p;
  } finally {
    inflight.delete(key);
  }
}

/** Keys include the project's data_version, so a sync makes old entries unreachable automatically. */
export function invalidateLocal(prefix: string) {
  l1.delPrefix(prefix);
}

export function cacheSize() {
  return l1.size;
}
