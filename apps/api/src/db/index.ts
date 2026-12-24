// One small database interface for two drivers:
//  - PGlite: real Postgres compiled to WebAssembly, runs inside Node. Zero setup for dev and tests.
//  - pg (node-postgres) Pool: any Postgres in production (Neon, Supabase, Cloud SQL, RDS).
// Both speak the same SQL with $1 parameters, so the rest of the code doesn't care which one runs.
import fs from 'node:fs';
import pg from 'pg';
import { config } from '../config.js';
import { logger } from '../logger.js';

export interface Queryable {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount?: number | null }>;
}

export interface Db extends Queryable {
  kind: 'pglite' | 'postgres';
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

// Postgres returns BIGINT (int8) and NUMERIC as strings by default; parse them as numbers
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));

async function createPglite(dataDir?: string): Promise<Db> {
  const { PGlite } = await import('@electric-sql/pglite');
  // Same number parsing as the pg driver below (NUMERIC 1700, INT8 20)
  const parsers = { 1700: (v: string) => Number(v), 20: (v: string) => Number(v) };
  // PGlite creates only the last folder, so make the whole path first (fresh clones have no .data folder)
  if (dataDir && !dataDir.startsWith('memory://')) fs.mkdirSync(dataDir, { recursive: true });
  const db = dataDir ? new PGlite(dataDir, { parsers }) : new PGlite({ parsers });
  await db.waitReady;
  const q: Queryable = { query: (sql, params) => db.query(sql, params as any[]) as any };
  return {
    kind: 'pglite',
    query: q.query,
    tx: (fn) => db.transaction((t) => fn({ query: (sql, params) => t.query(sql, params as any[]) as any })),
    exec: async (sql) => {
      await db.exec(sql);
    },
    close: () => db.close(),
  };
}

function createPostgres(url: string): Db {
  const pool = new pg.Pool({
    connectionString: url,
    max: config.DATABASE_POOL_MAX,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    // Managed Postgres (Neon, Supabase) requires TLS
    ssl: /sslmode=(require|verify)/.test(url) || /neon\.tech|supabase\.co/.test(url) ? { rejectUnauthorized: false } : undefined,
    statement_timeout: 30_000,
  });
  pool.on('error', (err) => logger.error({ err }, 'postgres pool error'));
  return {
    kind: 'postgres',
    query: (sql, params) => pool.query(sql, params as any[]) as any,
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn({ query: (sql, params) => client.query(sql, params as any[]) as any });
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    exec: async (sql) => {
      await pool.query(sql);
    },
    close: () => pool.end(),
  };
}

export async function createDb(url = config.DATABASE_URL): Promise<Db> {
  if (url.startsWith('postgres://') || url.startsWith('postgresql://')) return createPostgres(url);
  if (url === 'memory://') return createPglite();
  const dir = url.replace(/^pglite:\/\//, '') || './.data/pglite';
  return createPglite(dir);
}
