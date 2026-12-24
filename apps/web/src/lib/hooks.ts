import { useEffect, useState } from 'react';
import { useQuery, useQueryClient, type UseQueryOptions } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { api } from './api';
import { useAuth } from './auth';

/** Org-scoped GET with caching. Query keys include the org so switching orgs never mixes data. */
export function useOrgQuery<T = any>(path: string | null, opts: Partial<UseQueryOptions<T>> = {}) {
  const { org } = useAuth();
  return useQuery<T>({
    queryKey: ['org', org?.id, path],
    queryFn: ({ signal }) => api<T>(`/orgs/${org!.id}${path}`, { signal }),
    enabled: !!org && !!path,
    staleTime: 30_000,
    ...opts,
  });
}

export function useInvalidateOrg() {
  const qc = useQueryClient();
  const { org } = useAuth();
  return (prefix?: string) => qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'org' && q.queryKey[1] === org?.id && (!prefix || String(q.queryKey[2]).startsWith(prefix)) });
}

/** Date range kept in the URL (?from=&to=) so every view is shareable and bookmarkable. */
export function useRange() {
  const [params, setParams] = useSearchParams();
  const days = Number(params.get('days') ?? 90);
  const to = params.get('to') ?? new Date().toISOString().slice(0, 10);
  const from = params.get('from') ?? new Date(Date.parse(to) - days * 864e5).toISOString().slice(0, 10);
  const set = (next: { from?: string; to?: string; days?: number }) => {
    const p = new URLSearchParams(params);
    if (next.days) {
      p.set('days', String(next.days));
      p.delete('from');
      p.delete('to');
    }
    if (next.from) p.set('from', next.from);
    if (next.to) p.set('to', next.to);
    setParams(p, { replace: true });
  };
  return { from, to, days: params.get('from') ? null : days, qs: `from=${from}&to=${to}`, set };
}

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Live server events (sync progress, notifications) over SSE, with auto-reconnect. */
export function useLiveEvents(onEvent: (type: string, data: any) => void) {
  const { org } = useAuth();
  useEffect(() => {
    if (!org) return;
    let es: EventSource | null = null;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;
    const connect = async () => {
      try {
        const { ticket } = await api<{ ticket: string }>(`/orgs/${org.id}/events/ticket`, { method: 'POST' });
        if (stopped) return;
        es = new EventSource(`/api/v1/orgs/${org.id}/events?ticket=${encodeURIComponent(ticket)}`);
        for (const type of ['sync.started', 'sync.progress', 'sync.finished', 'sync.failed', 'notification', 'data.updated']) {
          es.addEventListener(type, (e) => onEvent(type, JSON.parse((e as MessageEvent).data)));
        }
        es.onerror = () => {
          es?.close();
          if (!stopped) retry = setTimeout(connect, 10_000); // a new ticket each time
        };
      } catch {
        if (!stopped) retry = setTimeout(connect, 20_000);
      }
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      es?.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [org?.id]);
}
