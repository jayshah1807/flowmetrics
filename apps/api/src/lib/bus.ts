// Real-time events (sync progress, new notifications) pushed to browsers over SSE.
// One instance: an in-process EventEmitter. Many instances: Redis pub/sub fans out to all of them.
import { EventEmitter } from 'node:events';
import { config } from '../config.js';
import { logger } from '../logger.js';

export interface BusEvent {
  orgId: string;
  type: 'sync.started' | 'sync.progress' | 'sync.finished' | 'sync.failed' | 'notification' | 'data.updated';
  userId?: string; // only deliver to this user
  data: Record<string, unknown>;
}

const local = new EventEmitter();
local.setMaxListeners(0);
let pub: any = null;
const CHANNEL = 'flowmetric:events';

export async function initBus() {
  if (!config.REDIS_URL) return;
  const { default: Redis } = await import('ioredis');
  pub = new Redis(config.REDIS_URL);
  const sub = new Redis(config.REDIS_URL);
  await sub.subscribe(CHANNEL);
  sub.on('message', (_ch: string, msg: string) => {
    try {
      local.emit('event', JSON.parse(msg));
    } catch {
      /* ignore bad messages */
    }
  });
  logger.info('event bus using Redis pub/sub');
}

export function publish(event: BusEvent) {
  if (pub) pub.publish(CHANNEL, JSON.stringify(event)).catch(() => local.emit('event', event));
  else local.emit('event', event);
}

export function subscribe(fn: (e: BusEvent) => void): () => void {
  local.on('event', fn);
  return () => local.off('event', fn);
}
