import { useOrgQuery, useRange } from '../../lib/hooks';
import { fmtDays, fmtPct } from '../../lib/format';
import { Chart, PALETTE } from '../../components/Chart';
import { Badge, Card, ErrorState, Spinner, Stat } from '../../components/ui';
import type { ProjectTabProps } from './ProjectPage';

export default function Team({ projectId, drill }: ProjectTabProps) {
  const range = useRange();
  const { data, error } = useOrgQuery<any>(`/projects/${projectId}/overview?${range.qs}`);
  if (error) return <ErrorState error={error} />;
  if (!data) return <Spinner />;
  const people = data.workload.filter((w: any) => w.assignee !== 'Unassigned');
  const donut = (rows: any[], name: string) => ({
    tooltip: { trigger: 'item' as const, formatter: '{b}: {c} ({d}%)' },
    legend: { type: 'scroll' as const, orient: 'vertical' as const, right: 0, top: 'middle' },
    series: [{ name, type: 'pie' as const, radius: ['48%', '75%'], center: ['35%', '50%'], itemStyle: { borderRadius: 6, borderColor: 'transparent', borderWidth: 2 }, label: { show: false }, data: rows.slice(0, 8).map((r: any) => ({ name: r.name, value: r.value })) }],
  });

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-[1fr_380px]">
        <Card title="Workload" subtitle="Open work per person. Red = over the WIP limit. Click a bar to see their issues.">
          <Chart
            ariaLabel="Open story points and in-progress items per person"
            height={Math.max(240, people.length * 34 + 60)}
            onClick={(p) => p.name && drill({ assignee: p.name, status: 'in_progress' })}
            option={{
              tooltip: { trigger: 'axis' },
              legend: { top: 0, right: 0 },
              grid: { left: 110, top: 34 },
              xAxis: { type: 'value' },
              yAxis: { type: 'category', data: people.map((w: any) => w.assignee), inverse: true },
              series: [
                { name: 'Open points', type: 'bar', data: people.map((w: any) => w.openPoints), itemStyle: { borderRadius: [0, 4, 4, 0] } },
                { name: 'In progress', type: 'bar', data: people.map((w: any) => ({ value: w.inProgress, itemStyle: { color: w.overloaded ? '#f43f5e' : PALETTE[1], borderRadius: [0, 4, 4, 0] } })) },
                { name: 'Done (30d)', type: 'bar', data: people.map((w: any) => w.doneLast30), color: '#10b981', itemStyle: { borderRadius: [0, 4, 4, 0] } },
              ],
            }}
          />
        </Card>
        <Card title="Where effort went" subtitle={`Completed work by type, ${data.range.from} → ${data.range.to}`}>
          <Chart ariaLabel="Share of completed work by issue type" height={260} option={donut(data.allocation.byType, 'Type')} />
        </Card>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Effort by epic" subtitle="Top epics by completed work">
          <Chart ariaLabel="Share of completed work by epic" height={260} option={donut(data.allocation.byEpic, 'Epic')} />
        </Card>
        <Card title="Quality" subtitle="Bugs in the selected period">
          <div className="mb-4 grid grid-cols-3 gap-3">
            <Stat label="Created" value={data.bugs.createdInRange} />
            <Stat label="Resolved" value={data.bugs.resolvedInRange} tone={data.bugs.resolvedInRange >= data.bugs.createdInRange ? 'good' : 'bad'} />
            <Stat label="Time to fix" value={fmtDays(data.bugs.mttrDays)} hint={`P85 ${fmtDays(data.bugs.p85ResolveDays)}`} />
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-slate-500">Open by priority:</span>
            {data.bugs.openByPriority.map((p: any) => (
              <button key={p.priority} onClick={() => drill({ type: 'Bug', status: 'todo' })}>
                <Badge tone={p.priority === 'Highest' || p.priority === 'High' ? 'red' : 'slate'}>
                  {p.priority}: {p.count}
                </Badge>
              </button>
            ))}
          </div>
          <p className="mt-3 text-sm text-slate-500">{fmtPct(data.bugs.bugShareOfDonePct)} of completed work was bug fixing.</p>
        </Card>
      </div>
    </div>
  );
}
