import { AlertTriangle, Info, OctagonAlert } from 'lucide-react';
import { useOrgQuery, useRange } from '../../lib/hooks';
import { fmtDays, fmtNum, fmtPct, SEVERITY_STYLE } from '../../lib/format';
import { Chart, PALETTE } from '../../components/Chart';
import { ScoreRing } from '../../components/brand';
import { Badge, Card, cx, ErrorState, Skeleton, Stat } from '../../components/ui';
import type { ProjectTabProps } from './ProjectPage';

const ICON = { critical: OctagonAlert, warning: AlertTriangle, info: Info };

export default function Overview({ projectId, drill }: ProjectTabProps) {
  const range = useRange();
  const { data, error, refetch, isLoading } = useOrgQuery<any>(`/projects/${projectId}/overview?${range.qs}`);
  const { data: trend } = useOrgQuery<any[]>(`/projects/${projectId}/trend?days=30`);
  if (error) return <ErrorState error={error} onRetry={refetch} />;
  if (isLoading || !data) return <div className="grid gap-4 lg:grid-cols-3">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-56" />)}</div>;

  const s = data.activeSprint;
  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Project health" subtitle="Weighted from five parts; each one is shown">
          <div className="flex items-center gap-6">
            <ScoreRing score={data.health.score} size={112} />
            <div className="flex-1 space-y-2.5">
              {data.health.components.map((c: any) => (
                <div key={c.name} title={c.detail}>
                  <div className="flex justify-between text-xs">
                    <span className="text-slate-600 dark:text-slate-300">
                      {c.name} <span className="text-slate-400">({Math.round(c.weight * 100)}%)</span>
                    </span>
                    <span className="font-semibold tabular-nums">{c.score ?? <span className="font-normal text-slate-400">not enough data</span>}</span>
                  </div>
                  <div className="mt-1 h-1.5 rounded-full bg-slate-100 dark:bg-slate-800">
                    {c.score !== null && <div className="h-1.5 rounded-full" style={{ width: `${c.score}%`, background: c.score >= 80 ? '#10b981' : c.score >= 50 ? '#f59e0b' : '#f43f5e' }} />}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </Card>
        <Card title="Insights" subtitle="Generated from your data" className="lg:col-span-2">
          <ul className="grid gap-2.5 md:grid-cols-2">
            {data.insights.map((i: any, idx: number) => {
              const Icon = ICON[i.severity as keyof typeof ICON];
              return (
                <li key={idx} className={cx('rounded-xl border p-3 text-sm', SEVERITY_STYLE[i.severity as keyof typeof SEVERITY_STYLE])}>
                  <div className="flex items-center gap-2 font-semibold">
                    <Icon className="h-4 w-4 shrink-0" /> {i.title}
                  </div>
                  <p className="mt-1 opacity-80">{i.detail}</p>
                </li>
              );
            })}
          </ul>
        </Card>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-6">
        <Stat label="Backlog health" value={data.backlog.score} hint={`${data.backlog.readyPct}% fully ready`} onClick={() => drill({ sprint: 'backlog', sort: 'health' })} />
        <Stat label="Cycle time P85" value={fmtDays(data.flow.cycleTime.p85)} hint={`median ${fmtDays(data.flow.cycleTime.p50)}`} />
        <Stat label="Throughput" value={fmtNum(data.flow.avgThroughputPerWeek, 1)} hint="items done per week" />
        <Stat label="Velocity" value={fmtNum(data.velocity.average, 1)} hint={`${data.velocity.unit} per sprint, ${data.velocity.trend}`} />
        <Stat label="Aging at risk" value={data.flow.agingAtRisk} hint={`of ${data.flow.agingCount} in progress`} tone={data.flow.agingAtRisk > 3 ? 'bad' : 'neutral'} onClick={() => drill({ status: 'in_progress', sort: 'updated' })} />
        <Stat label="Open bugs" value={data.bugs.openBugs} hint={`fixed in ${fmtDays(data.bugs.mttrDays)} avg`} onClick={() => drill({ type: 'Bug', status: 'todo' })} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card
          title={s ? `${s.sprint.name} burndown` : 'Active sprint'}
          subtitle={s ? `${fmtPct(s.completionPct)} done · ${s.daysLeft} days left · ${s.scopeChangePct}% scope change` : 'No active sprint'}
          action={s && <Badge tone={s.onTrack === false ? 'red' : s.onTrack ? 'green' : 'slate'}>{s.onTrack === false ? 'Behind' : s.onTrack ? 'On track' : 'Just started'}</Badge>}
        >
          {s ? (
            <Chart
              ariaLabel="Sprint burndown: remaining work against the ideal line"
              option={{
                tooltip: { trigger: 'axis' },
                legend: { top: 0, right: 0 },
                xAxis: { type: 'category', data: s.burndown.map((b: any) => b.day.slice(5)) },
                yAxis: { type: 'value', name: s.unit },
                series: [
                  { name: 'Remaining', type: 'line', data: s.burndown.map((b: any) => b.remaining), smooth: true, areaStyle: { opacity: 0.12 }, lineStyle: { width: 3 } },
                  { name: 'Ideal', type: 'line', data: s.burndown.map((b: any) => b.ideal), lineStyle: { type: 'dashed' }, symbol: 'none', color: '#94a3b8' },
                  { name: 'Scope', type: 'line', step: 'end', data: s.burndown.map((b: any) => b.scope), symbol: 'none', color: '#f59e0b', lineStyle: { width: 1.5 } },
                ],
              }}
            />
          ) : (
            <p className="py-16 text-center text-sm text-slate-500">This project has no active sprint.</p>
          )}
        </Card>
        <Card title="Health trend" subtitle="Last 30 days, rebuilt from Jira history">
          <Chart
            ariaLabel="Health and backlog score over the last 30 days"
            option={{
              tooltip: { trigger: 'axis' },
              legend: { top: 0, right: 0 },
              xAxis: { type: 'category', data: (trend ?? []).map((t) => t.day.slice(5)) },
              yAxis: { type: 'value', min: (v: any) => Math.max(0, Math.floor(v.min / 10) * 10 - 10), max: 100 },
              series: [
                { name: 'Health', type: 'line', smooth: true, data: (trend ?? []).map((t) => t.health), lineStyle: { width: 3 }, areaStyle: { opacity: 0.1 } },
                { name: 'Backlog', type: 'line', smooth: true, data: (trend ?? []).map((t) => t.backlog), color: PALETTE[1] },
              ],
            }}
          />
        </Card>
        <Card title="Throughput" subtitle="Items completed per week. Click a bar to see them.">
          <Chart
            ariaLabel="Items completed per week"
            onClick={() => drill({ status: 'done', sort: 'updated' })}
            option={{
              tooltip: { trigger: 'axis' },
              xAxis: { type: 'category', data: data.flow.throughputPerWeek.map((w: any) => w.week.slice(5)) },
              yAxis: { type: 'value', minInterval: 1 },
              series: [{ type: 'bar', data: data.flow.throughputPerWeek.map((w: any) => w.count), itemStyle: { borderRadius: [6, 6, 0, 0] }, markLine: { symbol: 'none', data: [{ type: 'average', name: 'avg' }], lineStyle: { color: '#94a3b8' } } }],
            }}
          />
        </Card>
        <Card title="Velocity" subtitle={`Committed vs completed (${data.velocity.unit}) · predictability ${data.velocity.predictability === null ? 'needs 2+ finished sprints' : `${data.velocity.predictability}%`}`}>
          <Chart
            ariaLabel="Committed versus completed work per sprint"
            option={{
              tooltip: { trigger: 'axis' },
              legend: { top: 0, right: 0 },
              xAxis: { type: 'category', data: data.velocity.sprints.map((v: any) => v.name.replace(/^.*Sprint /, 'S')) },
              yAxis: [{ type: 'value' }, { type: 'value', max: 100, axisLabel: { formatter: '{value}%' }, splitLine: { show: false } }],
              series: [
                { name: 'Committed', type: 'bar', data: data.velocity.sprints.map((v: any) => v.committed), color: '#cbd5e1', itemStyle: { borderRadius: [4, 4, 0, 0] } },
                { name: 'Completed', type: 'bar', data: data.velocity.sprints.map((v: any) => v.completed), itemStyle: { borderRadius: [4, 4, 0, 0] } },
                { name: 'Say/do %', type: 'line', yAxisIndex: 1, data: data.velocity.sprints.map((v: any) => v.sayDoPct), symbol: 'circle', color: PALETTE[2], tooltip: { valueFormatter: (v: any) => `${v}%` }, lineStyle: { opacity: 0 } },
              ],
            }}
          />
        </Card>
      </div>
    </div>
  );
}
