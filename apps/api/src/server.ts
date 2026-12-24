// Entry point. ROLE=all (default) runs the API and the scheduler in one process,
// which is perfect for a single free instance. At scale: ROLE=api (many) + ROLE=worker (one).
import { config } from './config.js';
import { setDb } from './context.js';
import { createDb } from './db/index.js';
import { migrate } from './db/migrations.js';
import { initBus } from './lib/bus.js';
import { initRedis } from './lib/cache.js';
import { logger } from './logger.js';
import { createApp } from './app.js';
import { startScheduler, stopScheduler } from './scheduler.js';
import { seedDemo, DEMO_PASSWORD } from './services/demo.js';

const role = process.argv.find((a) => a.startsWith('--role='))?.split('=')[1] ?? config.ROLE;

const db = await createDb();
setDb(db);
await migrate(db);
await initRedis();
await initBus();
logger.info({ db: db.kind, role }, 'database ready');

if (config.SEED_DEMO && role !== 'worker') {
  seedDemo()
    .then((r) => r && logger.info(`Demo ready. Sign in as owner@flowmetric.dev / ${DEMO_PASSWORD}`))
    .catch((err) => logger.error({ err }, 'demo seed failed'));
}

let server: ReturnType<ReturnType<typeof createApp>['listen']> | null = null;
if (role !== 'worker') {
  const app = createApp();
  server = app.listen(config.PORT, () => logger.info(`Flowmetric API listening on :${config.PORT} (docs: ${config.API_URL}/api/docs)`));
  server.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EADDRINUSE') {
      logger.fatal(`Port ${config.PORT} is already used by another program. Stop it, or start Flowmetric on another port: PORT=4100 npm run dev`);
      process.exit(1);
    }
    throw err;
  });
  server.keepAliveTimeout = 65_000; // longer than typical load balancer idle timeouts
  server.headersTimeout = 66_000;
}
if (role !== 'api') startScheduler();

// Graceful shutdown: stop accepting, finish in-flight requests, close the database
let closing = false;
async function shutdown(signal: string) {
  if (closing) return;
  closing = true;
  logger.info({ signal }, 'shutting down');
  stopScheduler();
  const force = setTimeout(() => process.exit(1), 15_000);
  force.unref();
  if (server) await new Promise((r) => server!.close(r));
  await db.close();
  process.exit(0);
}
process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled rejection'));
