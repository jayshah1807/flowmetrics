// All settings come from environment variables, validated once at startup.
// A missing or wrong value fails fast with a clear message instead of a crash later.
import 'dotenv/config';
import { z } from 'zod';

const bool = z.union([z.boolean(), z.string()]).transform((v) => v === true || v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  ROLE: z.enum(['all', 'api', 'worker']).default('all'),
  // On Render the public URL is provided as RENDER_EXTERNAL_URL, so nothing needs to be typed in
  APP_URL: z.string().url().default(process.env.RENDER_EXTERNAL_URL || 'http://localhost:5173'), // where the React app lives
  API_URL: z.string().url().default(process.env.RENDER_EXTERNAL_URL || 'http://localhost:4000'), // public URL of this API (for OAuth/webhooks)
  // Empty = embedded Postgres (PGlite) in ./.data. "memory://" = in-memory (tests).
  DATABASE_URL: z.string().default(''),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  REDIS_URL: z.string().default(''),
  JWT_SECRET: z.string().min(32).default('dev-only-jwt-secret-change-me-please-32chars'),
  // 32-byte key, base64. Encrypts Jira tokens at rest. Generate: openssl rand -base64 32
  ENCRYPTION_KEY: z.string().default('ZGV2LW9ubHktZW5jcnlwdGlvbi1rZXktMzJieXRlcyE='),
  ACCESS_TOKEN_TTL_MIN: z.coerce.number().int().min(1).max(60).default(15),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
  ATLASSIAN_CLIENT_ID: z.string().default(''),
  ATLASSIAN_CLIENT_SECRET: z.string().default(''),
  ATLASSIAN_SCOPES: z
    .string()
    .default('offline_access read:jira-user read:jira-work read:board-scope:jira-software read:sprint:jira-software read:issue-details:jira read:jql:jira read:project:jira manage:jira-webhook'),
  SYNC_INTERVAL_MIN: z.coerce.number().int().min(5).max(1440).default(15),
  SEED_DEMO: bool.default(true),
  METRICS_TOKEN: z.string().default(''), // protects /metrics when set
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  RATE_LIMIT_SCALE: z.coerce.number().min(0.1).max(10000).default(1),
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(1),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:\n' + parsed.error.issues.map((i) => ` - ${i.path.join('.')}: ${i.message}`).join('\n'));
  process.exit(1);
}

export const config = parsed.data;
export const isProd = config.NODE_ENV === 'production';
export const isTest = config.NODE_ENV === 'test';

if (isProd) {
  // Refuse to run production with the development secrets
  const weak = [config.JWT_SECRET.startsWith('dev-only') && 'JWT_SECRET', config.ENCRYPTION_KEY.startsWith('ZGV2LW9ubHk') && 'ENCRYPTION_KEY'].filter(Boolean);
  if (weak.length) {
    console.error(`Set strong values for ${weak.join(', ')} in production.`);
    process.exit(1);
  }
}
