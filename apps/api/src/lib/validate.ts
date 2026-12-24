import type { Request } from 'express';
import type { z } from 'zod';

/** Parse and validate input. Throws ZodError → 400 with field-level messages. */
export const body = <T extends z.ZodTypeAny>(req: Request, schema: T): z.infer<T> => schema.parse(req.body ?? {});
export const query = <T extends z.ZodTypeAny>(req: Request, schema: T): z.infer<T> => schema.parse(req.query ?? {});

/** Opaque cursor for keyset pagination (stable, fast on big tables, unlike OFFSET). */
export function encodeCursor(values: unknown[]): string {
  return Buffer.from(JSON.stringify(values)).toString('base64url');
}
export function decodeCursor<T extends unknown[]>(cursor: string | undefined): T | null {
  if (!cursor) return null;
  try {
    const v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    return Array.isArray(v) ? (v as T) : null;
  } catch {
    return null;
  }
}

/** CSV with protection against formula injection (=, +, -, @ at the start of a cell). */
export function toCsv(rows: Record<string, unknown>[], columns: string[]): string {
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? '' : Array.isArray(v) ? v.join('; ') : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.join(','), ...rows.map((r) => columns.map((c) => cell(r[c])).join(','))].join('\r\n');
}
