// The Express application. Request flow:
// request id → logging → security headers → CORS → compression → JSON body (raw kept for webhook HMAC)
// → cookies → global rate limit → authenticate → routes (org routes: loadOrg → requirePerm) → 404 → errors
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import client from 'prom-client';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config, isProd } from './config.js';
import { getDb } from './context.js';
import { logger } from './logger.js';
import { cacheSize, cacheStats } from './lib/cache.js';
import { errorHandler, notFoundHandler } from './lib/errors.js';
import { rateLimit } from './lib/ratelimit.js';
import { safeEqual } from './lib/crypto.js';
import { authenticate, loadOrg } from './middleware/auth.js';
import { authRouter } from './routes/auth.js';
import { createOrgRouter, inviteRouter, orgRouter } from './routes/org.js';
import { integrationsRouter, oauthRouter, webhookRouter } from './routes/integrations.js';
import { dataRouter } from './routes/data.js';
import { adminRouter, eventsRouter } from './routes/admin.js';
import { openApiDocument } from './openapi.js';

client.collectDefaultMetrics({ prefix: 'flowmetric_' });
const httpDuration = new client.Histogram({ name: 'flowmetric_http_request_duration_seconds', help: 'HTTP request duration', labelNames: ['method', 'route', 'status'], buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5] });
new client.Gauge({ name: 'flowmetric_cache_entries', help: 'Entries in the L1 cache', collect() { this.set(cacheSize()); } });
new client.Gauge({ name: 'flowmetric_cache_hit_ratio', help: 'Cache hit ratio', collect() { const t = cacheStats.hits + cacheStats.misses; this.set(t ? cacheStats.hits / t : 0); } });

export function createApp() {
  const app = express();
  app.set('trust proxy', config.TRUST_PROXY); // correct client IPs behind Render/Cloud Run load balancers
  app.disable('x-powered-by');

  app.use(
    pinoHttp({
      logger,
      genReqId: (req, res) => {
        const id = (req.headers['x-request-id'] as string)?.slice(0, 64) || crypto.randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
      autoLogging: { ignore: (req) => req.url === '/healthz' || req.url === '/readyz' },
      customLogLevel: (_req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
    }),
  );
  app.use((req, res, next) => {
    const end = httpDuration.startTimer({ method: req.method });
    res.on('finish', () => end({ route: req.route?.path ?? (res.statusCode === 404 ? 'not_found' : req.baseUrl || 'other'), status: String(res.statusCode) }));
    next();
  });
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:', 'https:'], connectSrc: ["'self'"], frameAncestors: ["'none'"] },
      },
      crossOriginEmbedderPolicy: false,
    }),
  );
  app.use(cors({ origin: config.APP_URL, credentials: true, exposedHeaders: ['X-Request-Id', 'RateLimit-Remaining'] }));
  app.use(compression({ filter: (req, res) => (req.path.endsWith('/events') ? false : compression.filter(req, res)) })); // never buffer SSE
  app.use(express.json({ limit: '1mb', verify: (req, _res, buf) => ((req as express.Request).rawBody = buf) }));
  app.use(cookieParser());

  // Health checks for load balancers / Kubernetes probes
  app.get('/healthz', (_req, res) => res.json({ ok: true }));
  app.get('/readyz', async (_req, res) => {
    try {
      await getDb().query('SELECT 1');
      res.json({ ok: true, db: getDb().kind });
    } catch {
      res.status(503).json({ ok: false });
    }
  });
  app.get('/metrics', async (req, res) => {
    if (config.METRICS_TOKEN && !safeEqual(req.get('authorization') ?? '', `Bearer ${config.METRICS_TOKEN}`)) return res.status(401).end();
    res.setHeader('Content-Type', client.register.contentType);
    res.send(await client.register.metrics());
  });

  const doc = openApiDocument(config.API_URL);
  app.get('/api/openapi.json', (_req, res) => res.json(doc));
  app.use('/api/docs', helmet({ contentSecurityPolicy: false }), swaggerUi.serve, swaggerUi.setup(doc, { customSiteTitle: 'Flowmetric API' }));

  const api = express.Router();
  api.use(rateLimit({ name: 'global', limit: 600, windowSec: 60, key: (req) => req.ip ?? 'anon' }));
  api.use('/webhooks', webhookRouter); // signed by secret, no user auth
  api.use('/oauth', oauthRouter); // browser redirect from Atlassian
  api.use(authenticate);
  api.use('/auth', authRouter);
  api.use('/invitations', inviteRouter);
  api.use('/orgs', createOrgRouter);
  api.use('/orgs/:orgId/events', eventsRouter); // ticket-authenticated stream
  api.use('/orgs/:orgId', loadOrg, rateLimit({ name: 'org', limit: 1200, windowSec: 60 }));
  api.use('/orgs/:orgId', orgRouter);
  api.use('/orgs/:orgId/integrations', integrationsRouter);
  api.use('/orgs/:orgId', dataRouter);
  api.use('/orgs/:orgId', adminRouter);
  app.use('/api/v1', api);
  app.use('/api', notFoundHandler);

  // Single-service deploy: serve the built React app from the same origin (no CORS, one free instance)
  const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  if (isProd && fs.existsSync(webDist)) {
    app.use(express.static(webDist, { maxAge: '1y', index: false, setHeaders: (res, p) => p.endsWith('.html') && res.setHeader('Cache-Control', 'no-cache') }));
    app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
  }

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
