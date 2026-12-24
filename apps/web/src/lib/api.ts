// API client.
//  - Access token lives in memory only (not localStorage), so injected scripts can't read it.
//  - On 401 it refreshes the session once (single-flight) using the httpOnly cookie, then retries.
//  - Errors become ApiError with the server's code/message for friendly UI messages.

export class ApiError extends Error {
  constructor(public status: number, message: string, public code = 'error', public details?: unknown) {
    super(message);
  }
}

let accessToken: string | null = null;
let onSessionExpired: (() => void) | null = null;
let refreshing: Promise<boolean> | null = null;

export function setAccessToken(t: string | null) {
  accessToken = t;
}
export function getAccessToken() {
  return accessToken;
}
export function onExpired(fn: () => void) {
  onSessionExpired = fn;
}

export async function refreshSession(): Promise<any | null> {
  const res = await fetch('/api/v1/auth/refresh', { method: 'POST', credentials: 'include', headers: { 'X-Requested-With': 'flowmetric' } });
  if (!res.ok || res.status === 204) return null;
  const data = await res.json();
  accessToken = data.accessToken;
  return data;
}

async function refreshOnce(): Promise<boolean> {
  if (!refreshing) refreshing = refreshSession().then((d) => !!d).finally(() => (refreshing = null));
  return refreshing;
}

export interface RequestOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  raw?: boolean; // return the Response (e.g. CSV downloads)
}

export async function api<T = any>(path: string, opts: RequestOptions = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json', 'X-Requested-With': 'flowmetric' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const res = await fetch(`/api/v1${path}`, { method: opts.method ?? 'GET', headers, body: opts.body === undefined ? undefined : JSON.stringify(opts.body), credentials: 'include', signal: opts.signal });

  if (res.status === 401 && !retried && !path.startsWith('/auth/login') && !path.startsWith('/auth/register')) {
    if (await refreshOnce()) return api<T>(path, opts, true);
    onSessionExpired?.();
  }
  if (opts.raw && res.ok) return res as unknown as T;
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const e = data?.error ?? {};
    const msg = e.details?.length && e.code === 'validation_error' ? e.details.map((d: any) => `${d.path ? d.path + ': ' : ''}${d.message}`).join(' · ') : e.message;
    throw new ApiError(res.status, msg || `Request failed (${res.status})`, e.code, e.details);
  }
  return data as T;
}

/** Download a file from an authenticated endpoint. */
export async function download(path: string, filename: string) {
  const res = await api<Response>(path, { raw: true });
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
