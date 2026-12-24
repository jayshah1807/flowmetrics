import { useOrgQuery, useRange } from '../../lib/hooks';
import { fmtDays, fmtNum, fmtPct } from '../../lib/format';
import { Chart } from '../../components/Chart';
import { Card, ErrorState, Skeleton, Stat } from '../../components/ui';
import type { ProjectTabProps } from './ProjectPage';

const pctLines = (c: any) => ({
  symbol: 'none',
  label: { formatter: '{b}', position: 'insideEndTop' as const, fontSize: 10 },
  lineStyle: { type: 'dashed' as const },
  data: [
    { name: `P50 ${c.p50}d`, yAxis: c.p50, lineStyle: { color: '#10b981' } },
    { name: `P85 ${c.p85}d`, yAxis: c.p85, lineStyle: { color: '#f59e0b' } },
    { name: `P95 ${c.p95}d`, yAxis: c.p95, lineStyle: { color: '#f43f5e' } },
  ],
});

export default function Flow({ projectId, openIssue }: ProjectTabProps) {
  const range = useRange();
  const { data: f, error, refetch } = useOrgQuery<any>(`/projects/${projectId}/flow?${range.qs}`);
  if (error) return <ErrorState error={error} onRetry={refetch} />;
  if (!f) return <div className="grid gap-4 lg:grid-cols-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-72" />)}</div>;

  const statuses = [...new Set<string>(f.aging.map((a: any) => a.status))];
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <Stat label="Cycle time P85" value={fmtDays(f.cycleTime.p85)} hint={`85% of items finish within this`} />
        <Stat label="Lead time P85" value={fmtDays(f.leadTime.p85)} hint="created → done" />
        <Stat label="Avg WIP" value={fmtNum(f.avgWip, 1)} hint="items in progress per day" />
        <Stat label="Flow efficiency" value={fmtPct(f.flowEfficiencyPct)} hint="active time vs waiting" tone={f.flowEfficiencyPct < 40 ? 'bad' : 'neutral'} />
        <Stat label="Bottleneck" value={<span className="text-lg">{f.bottleneck ?? '–'}</span>} hint="status where work spends longest" />
      </div>

      <Card title="Cumulative flow" subtitle="Bands that widen mean work is piling up. Drag the slider to zoom.">
        <Chart
          ariaLabel="Cumulative flow diagram of to do, in progress and done"
          height={320}
          option={{
            tooltip: { trigger: 'axis' },
            legend: { top: 0, right: 0 },
            grid: { bottom: 70 },
            dataZoom: [{ type: 'inside' }, { type: 'slider', height: 18, bottom: 16 }],
            xAxis: { type: 'category', boundaryGap: false, data: f.cfd.map((d: any) => d.day) },
            yAxis: { type: 'value' },
            series: [
              { name: 'Done', type: 'line', stack: 'cfd', areaStyle: {}, symbol: 'none', data: f.cfd.map((d: any) => d.done), color: '#10b981' },
              { name: 'In progress', type: 'line', stack: 'cfd', areaStyle: {}, symbol: 'none', data: f.cfd.map((d: any) => d.in_progress), color: '#06b6d4' },
              { name: 'To do', type: 'line', stack: 'cfd', areaStyle: {}, symbol: 'none', data: f.cfd.map((d: any) => d.todo), color: '#a5b4fc' },
            ],
          }}
        />
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Cycle time scatter" subtitle="Each dot is a finished item. Click a dot to open it.">
          <Chart
            ariaLabel="Cycle time of each completed item with percentile lines"
            height={320}
            onClick={(p) => p.data?.[2] && openIssue(p.data[2])}
            option={{
              tooltip: { formatter: (p: any) => (p.data ? `<b>${p.data[2]}</b><br/>Done ${p.data[0]}<br/>Cycle time ${p.data[1]}d` : '') },
              xAxis: { type: 'time', axisLabel: { hideOverlap: true, formatter: '{MMM} {d}' }, splitNumber: 6 },
              yAxis: { type: 'value', name: 'days' },
              series: [{ type: 'scatter', symbolSize: 8, data: f.scatter.map((s: any) => [s.doneDay, s.cycleDays, s.key]), itemStyle: { opacity: 0.7 }, markLine: pctLines(f.cycleTime) }],
            }}
          />
        </Card>
        <Card title="Aging work in progress" subtitle="Items still open, by status. Above the P85 line means at risk.">
          <Chart
            ariaLabel="Age of each in-progress item by status"
            height={320}
            onClick={(p) => p.data?.[2] && openIssue(p.data[2])}
            option={{
              tooltip: { formatter: (p: any) => (p.data ? `<b>${p.data[2]}</b> ${p.data[3]}<br/>${p.data[0]} for ${p.data[1]}d` : '') },
              xAxis: { type: 'category', data: statuses },
              yAxis: { type: 'value', name: 'age (days)' },
              series: [
                {
                  type: 'scatter',
                  symbolSize: 12,
                  data: f.aging.map((a: any) => ({ value: [a.status, a.ageDays, a.key, a.summary], itemStyle: { color: a.risk === 'at_risk' ? '#f43f5e' : a.risk === 'watch' ? '#f59e0b' : '#10b981' } })),
                  markLine: pctLines(f.cycleTime),
                },
              ],
            }}
          />
        </Card>
        <Card title="Time in status" subtitle="Average days per status for finished work. Orange = waiting.">
          <Chart
            ariaLabel="Average days spent in each status"
            option={{
              tooltip: { trigger: 'axis', valueFormatter: (v: any) => `${v} days` },
              grid: { left: 100 },
              xAxis: { type: 'value' },
              yAxis: { type: 'category', data: f.timeInStatus.map((t: any) => t.status), inverse: true },
              series: [{ type: 'bar', data: f.timeInStatus.map((t: any) => ({ value: t.avgDays, itemStyle: { color: t.isWait ? '#f59e0b' : '#6366f1', borderRadius: [0, 6, 6, 0] } })) }],
            }}
          />
        </Card>
        <Card title="Work in progress" subtitle="Items in progress each day">
          <Chart
            ariaLabel="Work in progress per day"
            option={{
              tooltip: { trigger: 'axis' },
              xAxis: { type: 'category', data: f.wip.map((w: any) => w.day.slice(5)) },
              yAxis: { type: 'value', minInterval: 1 },
              series: [{ type: 'line', data: f.wip.map((w: any) => w.count), smooth: true, symbol: 'none', areaStyle: { opacity: 0.15 }, color: '#06b6d4', markLine: { symbol: 'none', data: [{ type: 'average', name: 'avg' }], lineStyle: { color: '#94a3b8' } } }],
            }}
          />
        </Card>
      </div>
    </div>
  );
}
