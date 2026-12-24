// Holds shared singletons (the database) and the request-scoped types.
import type { Db } from './db/index.js';

let db: Db | null = null;
export function setDb(d: Db) {
  db = d;
}
export function getDb(): Db {
  if (!db) throw new Error('Database not initialized');
  return db;
}

export type Principal =
  | { type: 'user'; userId: string; familyId: string }
  | { type: 'api_key'; apiKeyId: string; orgId: string; permissions: string[]; createdBy: string | null; userId?: undefined };

export interface OrgContext {
  orgId: string;
  orgName: string;
  userId: string | null; // null for API keys
  actorName: string;
  roleKey: string | null;
  roleRank: number;
  permissions: string[];
  teamIds: string[];
  canSeeAllProjects: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      principal?: Principal & { apiKeyId?: string };
      org?: OrgContext;
      id?: string;
      rawBody?: Buffer;
    }
  }
}
