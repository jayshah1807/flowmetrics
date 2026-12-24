import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Download, Search, X } from 'lucide-react';
import { HEALTH_RULES } from '@flowmetric/core';
import { api, download } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useDebounced } from '../../lib/hooks';
import { timeAgo } from '../../lib/format';
import { LevelBadge } from '../../components/brand';
import { Badge, Button, Card, Empty, ErrorState, Spinner, useToast } from '../../components/ui';
import type { ProjectTabProps } from './ProjectPage';

const FILTERS = ['status', 'type', 'problem', 'sprint', 'assignee', 'sort'] as const;

export default function Issues({ projectId, openIssue }: ProjectTabProps) {
  const { org, can } = useAuth();
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const dq = useDebounced(q, 300);

  // Filters live in the URL: shareable, and the back button works
  const filters = useMemo(() => {
    const f: Record<string, string> = {};
    for (const k of FILTERS) if (params.get(k)) f[k] = params.get(k)!;
    if (dq) f.q = dq;
    return f;
  }, [params, dq]);
  const setFilter = (k: string, v: string) => {
    const p = new URLSearchParams(params);
    v ? p.set(k, v) : p.delete(k);
    setParams(p, { replace: true });
  };
  const qs = new URLSearchParams(filters).toString();

  const query = useInfiniteQuery({
    queryKey: ['org', org?.id, `/projects/${projectId}/issues`, qs],
    queryFn: ({ pageParam, signal }) => api(`/orgs/${org!.id}/projects/${projectId}/issues?${qs}&limit=50${pageParam ? `&cursor=${pageParam}` : ''}`, { signal }),
    initialPageParam: '' as string,
    getNextPageParam: (last: any) => last.nextCursor ?? undefined,
  });
  const items = query.data?.pages.flatMap((p: any) => p.items) ?? [];
  const total = query.data?.pages[0]?.total ?? 0;
  const active = Object.keys(filters).filter((k) => k !== 'sort').length;

  const exportCsv = async () => {
    try {
      await download(`/orgs/${org!.id}/projects/${projectId}/issues.csv?${qs}`, `issues-${new Date().toISOString().slice(0, 10)}.csv`);
    } catch (e) {
      toast('error', (e as Error).message);
    }
  };

  return (
    <Card padded={false}>
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-3 dark:border-slate-800">
        <div className="relative min-w-56 flex-1">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" />
          <input className="input pl-8" placeholder="Search key or summary…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search issues" />
        </div>
        <select className="input w-auto" aria-label="Status" value={filters.status ?? ''} onChange={(e) => setFilter('status', e.target.value)}>
          <option value="">Any status</option>
          <option value="todo">To do</option>
          <option value="in_progress">In progress</option>
          <option value="done">Done</option>
        </select>
        <select className="input w-auto" aria-label="Type" value={filters.type ?? ''} onChange={(e) => setFilter('type', e.target.value)}>
          <option value="">Any type</option>
          {['Story', 'Bug', 'Task', 'Epic'].map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
        <select className="input w-auto" aria-label="Health problem" value={filters.problem ?? ''} onChange={(e) => setFilter('problem', e.target.value)}>
          <option value="">Any health</option>
          {Object.values(HEALTH_RULES).map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </select>
        <select className="input w-auto" aria-label="Sprint" value={filters.sprint ?? ''} onChange={(e) => setFilter('sprint', e.target.value)}>
          <option value="">Sprint or backlog</option>
          <option value="current">In a sprint</option>
          <option value="backlog">Backlog only</option>
        </select>
        <select className="input w-auto" aria-label="Sort" value={filters.sort ?? 'updated'} onChange={(e) => setFilter('sort', e.target.value)}>
          <option value="updated">Recently updated</option>
          <option value="health">Worst health first</option>
          <option value="created">Newest</option>
          <option value="key">Key</option>
        </select>
        {active > 0 && (
          <Button variant="ghost" size="sm" onClick={() => (setQ(''), setParams(new URLSearchParams({ tab: 'issues' }), { replace: true }))}>
            <X className="h-3.5 w-3.5" /> Clear
          </Button>
        )}
        {can('exports:create') && (
          <Button variant="secondary" size="sm" onClick={exportCsv}>
            <Download className="h-3.5 w-3.5" /> CSV
          </Button>
        )}
      </div>
      <div className="px-4 py-2 text-xs text-slate-500">{query.isLoading ? 'Loading…' : `${total.toLocaleString()} issues${active ? ' match your filters' : ''}`}</div>
      {query.error && <ErrorState error={query.error} onRetry={() => query.refetch()} />}
      {!query.isLoading && !items.length && !query.error && <Empty title="No issues match">Try removing a filter.</Empty>}
      {items.length > 0 && (
        <div className="scrollbar-thin overflow-x-auto">
          <table className="w-full min-w-[900px] text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-800/40">
              <tr>
                {['Key', 'Summary', 'Type', 'Status', 'Assignee', 'Pts', 'Health', 'Updated'].map((h) => (
                  <th key={h} className="px-4 py-2 text-left font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {items.map((i: any) => (
                <tr key={i.id} onClick={() => openIssue(i.key)} className="cursor-pointer border-t border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40">
                  <td className="whitespace-nowrap px-4 py-2.5 font-medium">{i.key}</td>
                  <td className="max-w-md px-4 py-2.5">
                    <div className="truncate">{i.summary}</div>
                    {i.problems.length > 0 && <div className="mt-0.5 truncate text-xs text-amber-600">{i.problems.map((p: string) => (HEALTH_RULES as any)[p]?.label ?? p).join(' · ')}</div>}
                  </td>
                  <td className="px-4 py-2.5">{i.type}</td>
                  <td className="px-4 py-2.5">
                    <Badge tone={i.status_category === 'done' ? 'green' : i.status_category === 'in_progress' ? 'blue' : 'slate'}>{i.status}</Badge>
                  </td>
                  <td className="px-4 py-2.5 text-slate-500">{i.assignee ?? 'Unassigned'}</td>
                  <td className="px-4 py-2.5 tabular-nums">{i.story_points ?? '–'}</td>
                  <td className="px-4 py-2.5">
                    <LevelBadge score={i.health_score} />
                  </td>
                  <td className="whitespace-nowrap px-4 py-2.5 text-xs text-slate-500">{timeAgo(i.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {query.hasNextPage && (
        <div className="flex justify-center border-t border-slate-100 p-3 dark:border-slate-800">
          <Button variant="secondary" size="sm" onClick={() => query.fetchNextPage()} loading={query.isFetchingNextPage}>
            Load more
          </Button>
        </div>
      )}
      {query.isFetching && !query.isLoading && !query.isFetchingNextPage && <Spinner label="Updating…" />}
    </Card>
  );
}
