import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, ArrowDown, ArrowUp, FolderKanban, Plug } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { useOrgQuery, useRange } from '../lib/hooks';
import { fmtDays, fmtNum, fmtPct, SEVERITY_STYLE, timeAgo } from '../lib/format';
import { Chart } from '../components/Chart';
import { LevelBadge, Sparkline } from '../components/brand';
import { Badge, Button, Card, cx, Empty, ErrorState, Skeleton, Stat } from '../components/ui';

type SortKey = 'key' | 'health' | 'backlog' | 'cycleP85' | 'throughputWeek' | 'openBugs' | 'agingAtRisk';

export function PortfolioPage() {
  const range = useRange();
  const nav = useNavigate();
  const { can } = useAuth();
  const { data, isLoading, error, refetch } = useOrgQuery<any>(`/portfolio?${range.qs}`);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'health', dir: 1 });
  const [team, setTeam] = useState<string>('all');

  const trendBy = useMemo(() => {
    const m = new Map<string, { day: string; health: number }[]>();
    for (const t of data?.trend ?? []) m.set(t.projectId, [...(m.get(t.projectId) ?? []), t]);
    return m;
  }, [data]);

  const rows = useMemo(() => {
    const list = (data?.projects ?? []).filter((p: any) => team === 'all' || (p.team?.id ?? 'none') === team);
    return [...list].sort((a: any, b: any) => (a[sort.key] > b[sort.key] ? 1 : a[sort.key] < b[sort.key] ? -1 : 0) * sort.dir);
  }, [data, sort, team]);

  if (error) return <ErrorState error={error} onRetry={refetch} />;
  if (isLoading)
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">{[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-24" />)}</div>
        <Skeleton className="h-80" />
      </div>
    );
  if (!data.projects.length)
    return (
      <Card>
        <Empty icon={<Plug className="h-8 w-8" />} title="No projects yet" action={can('integrations:manage') ? <Button onClick={() => nav('/onboarding')}>Connect Jira</Button> : undefined}>
          {can('integrations:manage') ? 'Connect a Jira site, or load the demo data, to see your portfolio.' : 'Ask an admin to connect Jira, or to add you to a team that owns projects.'}
        </Empty>
      </Card>
    );

  // Heatmap: projects × days, health colour
  const days = [...new Set<string>(data.trend.map((t: any) => t.day))].sort();
  const projs = rows.map((r: any) => r);
  const heat = data.trend.flatMap((t: any) => {
    const y = projs.findIndex((p: any) => p.id === t.projectId);
    const x = days.indexOf(t.day);
    return y >= 0 && x >= 0 ? [[x, y, t.health]] : [];
  });

  const th = (key: SortKey, label: string, cls = 'text-right') => (
    <th className={cx('cursor-pointer select-none px-3 py-2.5 font-medium', cls)} onClick={() => setSort({ key, dir: sort.key === key ? ((-sort.dir) as 1 | -1) : 1 })} aria-sort={sort.key === key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <span className="inline-flex items-center gap-1">
        {label}
        {sort.key === key && (sort.dir === 1 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />)}
      </span>
    </th>
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Portfolio</h1>
          <p className="text-sm text-slate-500">
            {data.totals.projects} projects you can see · {range.from} → {range.to}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label className="text-xs text-slate-500" htmlFor="team-filter">
            Team
          </label>
          <select id="team-filter" className="input w-auto py-1.5" value={team} onChange={(e) => setTeam(e.target.value)}>
            <option value="all">All teams</option>
            {data.teams.map((t: any) => (
              <option key={t.id ?? 'none'} value={t.id ?? 'none'}>
                {t.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <Stat label="Average health" value={data.totals.avgHealth} hint="0–100, higher is better" tone={data.totals.avgHealth >= 80 ? 'good' : data.totals.avgHealth < 50 ? 'bad' : 'neutral'} />
        <Stat label="Projects at risk" value={data.totals.atRisk} hint="health below 50" tone={data.totals.atRisk ? 'bad' : 'good'} />
        <Stat label="Sprints behind" value={data.totals.sprintsBehind} hint="active sprints off track" tone={data.totals.sprintsBehind ? 'bad' : 'good'} />
        <Stat label="Aging items" value={data.totals.agingAtRisk} hint="older than P85 cycle time" tone={data.totals.agingAtRisk > 5 ? 'bad' : 'neutral'} />
        <Stat label="Open bugs" value={data.totals.openBugs} hint="across all projects" />
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card title="Health over the last 30 days" subtitle="Each cell is one project on one day. Click a row to open the project." className="xl:col-span-2" padded={false}>
          <div className="px-2 pt-2">
            <Chart
              ariaLabel="Heatmap of daily health score per project"
              height={Math.max(220, projs.length * 34 + 70)}
              onClick={(p) => p.data && nav(`/projects/${projs[p.data[1]].id}`)}
              option={{
                tooltip: { formatter: (p: any) => `<b>${projs[p.data[1]]?.key}</b> · ${days[p.data[0]]}<br/>Health <b>${p.data[2]}</b>` },
                grid: { left: 64, right: 16, top: 10, bottom: 56 },
                xAxis: { type: 'category', data: days.map((d) => d.slice(5)), splitArea: { show: false }, axisLabel: { interval: 4 } },
                yAxis: { type: 'category', data: projs.map((p: any) => p.key), inverse: true },
                visualMap: { min: 30, max: 100, orient: 'horizontal', left: 'center', bottom: 0, itemHeight: 140, calculable: false, inRange: { color: ['#f43f5e', '#f59e0b', '#fde68a', '#34d399', '#10b981'] } },
                series: [{ type: 'heatmap', data: heat, itemStyle: { borderColor: 'rgba(255,255,255,.6)', borderWidth: 1, borderRadius: 3 }, emphasis: { itemStyle: { shadowBlur: 6 } } }],
              }}
            />
          </div>
        </Card>
        <Card title="Needs attention" subtitle="The most important risk in each project">
          {!data.insights.length && <p className="text-sm text-slate-500">No significant risks right now.</p>}
          <ul className="space-y-2.5">
            {data.insights.map((i: any) => (
              <li key={i.projectId}>
                <Link to={`/projects/${i.projectId}`} className={cx('block rounded-xl border p-3 text-sm transition hover:shadow-sm', SEVERITY_STYLE[i.severity as keyof typeof SEVERITY_STYLE])}>
                  <div className="flex items-center gap-2 font-medium">
                    <AlertTriangle className="h-4 w-4 shrink-0" />
                    <span className="font-semibold">{i.projectKey}</span> {i.title}
                  </div>
                  <p className="mt-1 opacity-80">{i.detail}</p>
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Card title="Projects" subtitle="Click a column to sort" padded={false}>
        <div className="scrollbar-thin overflow-x-auto">
          <table className="w-full min-w-[960px] text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-800/40">
              <tr>
                {th('key', 'Project', 'text-left')}
                <th className="px-3 py-2.5 text-left font-medium">Team</th>
                {th('health', 'Health')}
                <th className="px-3 py-2.5 font-medium">30-day trend</th>
                {th('backlog', 'Backlog')}
                <th className="px-3 py-2.5 text-left font-medium">Active sprint</th>
                {th('cycleP85', 'Cycle P85')}
                {th('throughputWeek', 'Done / week')}
                {th('agingAtRisk', 'Aging')}
                {th('openBugs', 'Bugs')}
                <th className="px-3 py-2.5 text-right font-medium">Synced</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((p: any) => (
                <tr key={p.id} onClick={() => nav(`/projects/${p.id}`)} className="cursor-pointer border-t border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40">
                  <td className="px-3 py-3">
                    <div className="flex items-center gap-2">
                      <FolderKanban className="h-4 w-4 text-slate-400" />
                      <span className="font-semibold">{p.key}</span>
                      <span className="text-slate-500">{p.name}</span>
                    </div>
                  </td>
                  <td className="px-3 py-3 text-slate-500">{p.team?.name ?? '–'}</td>
                  <td className="px-3 py-3 text-right">
                    <LevelBadge score={p.health} />
                  </td>
                  <td className="px-3 py-3">
                    <div className="flex justify-center">
                      <Sparkline values={(trendBy.get(p.id) ?? []).map((t) => t.health)} />
                    </div>
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums">{p.backlog}</td>
                  <td className="px-3 py-3">
                    {p.sprint ? (
                      <div className="flex items-center gap-2">
                        <Badge tone={p.sprint.onTrack === false ? 'red' : p.sprint.onTrack ? 'green' : 'slate'}>{p.sprint.onTrack === false ? 'Behind' : p.sprint.onTrack ? 'On track' : 'Just started'}</Badge>
                        <span className="text-xs text-slate-500">
                          {fmtPct(p.sprint.completionPct)} done · {p.sprint.daysLeft}d left
                        </span>
                      </div>
                    ) : (
                      <span className="text-slate-400">No active sprint</span>
                    )}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums">{fmtDays(p.cycleP85)}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{fmtNum(p.throughputWeek, 1)}</td>
                  <td className={cx('px-3 py-3 text-right tabular-nums', p.agingAtRisk > 3 && 'font-semibold text-rose-600')}>{p.agingAtRisk}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{p.openBugs}</td>
                  <td className="px-3 py-3 text-right text-xs text-slate-500">{timeAgo(p.lastSyncedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-4 md:grid-cols-3">
        {data.teams.map((t: any) => (
          <Card key={t.id ?? 'none'} title={t.name} subtitle={`${t.projects} project${t.projects === 1 ? '' : 's'}`} action={<LevelBadge score={t.health} />}>
            <div className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <div className="text-xs text-slate-500">Aging items</div>
                <div className="font-semibold tabular-nums">{t.agingAtRisk}</div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Open bugs</div>
                <div className="font-semibold tabular-nums">{t.openBugs}</div>
              </div>
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
