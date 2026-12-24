import { useEffect, useState } from 'react';
import { useOrgQuery } from '../../lib/hooks';
import { fmtDate, fmtNum, fmtPct } from '../../lib/format';
import { Chart } from '../../components/Chart';
import { Badge, Card, cx, Empty, ErrorState, Spinner, Stat } from '../../components/ui';
import type { ProjectTabProps } from './ProjectPage';

const TAG = { added: { label: 'Added mid-sprint', tone: 'amber' }, removed: { label: 'Removed', tone: 'slate' }, carried_over: { label: 'Carried over', tone: 'red' } } as const;

export default function Sprints({ projectId, openIssue }: ProjectTabProps) {
  const { data, error } = useOrgQuery<any>(`/projects/${projectId}/sprints`);
  const [sprintId, setSprintId] = useState<number | null>(null);
  useEffect(() => {
    if (data && sprintId === null) setSprintId((data.sprints.find((s: any) => s.state === 'active') ?? data.sprints.find((s: any) => s.state === 'closed') ?? data.sprints[0])?.id ?? null);
  }, [data, sprintId]);
  const { data: detail, isLoading } = useOrgQuery<any>(sprintId ? `/projects/${projectId}/sprints/${sprintId}` : null);

  if (error) return <ErrorState error={error} />;
  if (!data) return <Spinner />;
  if (!data.sprints.length) return <Card><Empty title="No sprints">This project uses a Kanban board, or its sprints aren't visible to the connected Jira account. Flow metrics still work.</Empty></Card>;
  const r = detail?.report;

  return (
    <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
      <Card title="Sprints" padded={false}>
        <ul className="scrollbar-thin max-h-[640px] overflow-y-auto p-2">
          {data.sprints.map((s: any) => (
            <li key={s.id}>
              <button onClick={() => setSprintId(s.id)} className={cx('w-full rounded-lg px-3 py-2 text-left text-sm transition', sprintId === s.id ? 'bg-brand-50 dark:bg-brand-500/10' : 'hover:bg-slate-50 dark:hover:bg-slate-800/50')}>
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium">{s.name}</span>
                  <Badge tone={s.state === 'active' ? 'blue' : s.state === 'future' ? 'violet' : 'slate'}>{s.state}</Badge>
                </div>
                <div className="mt-0.5 text-xs text-slate-500">{s.startDate ? `${fmtDate(s.startDate)} → ${fmtDate(s.endDate)}` : 'Not started'}</div>
              </button>
            </li>
          ))}
        </ul>
      </Card>
      <div className="space-y-6">
        {isLoading && <Spinner />}
        {detail && !r && <Card><Empty title={`${detail.sprint.name} hasn't started`}>{detail.issues.length} issues are planned for it so far.</Empty></Card>}
        {r && (
          <>
            <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <Stat label="Completion" value={fmtPct(r.completionPct)} hint={`${fmtNum(r.completed, 1)} of ${fmtNum(r.committed + r.added - r.removed, 1)} ${r.unit}`} tone={r.completionPct >= 80 ? 'good' : r.sprint.state === 'closed' && r.completionPct < 60 ? 'bad' : 'neutral'} />
              <Stat label="Say / do" value={fmtPct(r.sayDoPct)} hint="committed work that got done" />
              <Stat label="Scope change" value={fmtPct(r.scopeChangePct)} hint={`+${fmtNum(r.added, 1)} / −${fmtNum(r.removed, 1)} ${r.unit}`} tone={r.scopeChangePct > 20 ? 'bad' : 'neutral'} />
              <Stat label={r.sprint.state === 'active' ? 'Not done yet' : 'Carried over'} value={fmtNum(r.carriedOver, 1)} hint={`${r.carriedOverKeys.length} issue${r.carriedOverKeys.length === 1 ? '' : 's'} not finished`} tone={r.carriedOver > 0 && r.sprint.state === 'closed' ? 'bad' : 'neutral'} />
            </div>
            <Card title={`${r.sprint.name} burndown`} subtitle={r.sprint.goal ? `Goal: ${r.sprint.goal}` : undefined}>
              <Chart
                ariaLabel="Sprint burndown with scope line"
                height={300}
                option={{
                  tooltip: { trigger: 'axis' },
                  legend: { top: 0, right: 0 },
                  xAxis: { type: 'category', data: r.burndown.map((b: any) => b.day.slice(5)) },
                  yAxis: { type: 'value', name: r.unit },
                  series: [
                    { name: 'Remaining', type: 'line', smooth: true, data: r.burndown.map((b: any) => b.remaining), areaStyle: { opacity: 0.12 }, lineStyle: { width: 3 } },
                    { name: 'Ideal', type: 'line', data: r.burndown.map((b: any) => b.ideal), lineStyle: { type: 'dashed' }, symbol: 'none', color: '#94a3b8' },
                    { name: 'Total scope', type: 'line', step: 'end', data: r.burndown.map((b: any) => b.scope), symbol: 'none', color: '#f59e0b' },
                  ],
                }}
              />
            </Card>
            <Card title="Issues in this sprint" subtitle="Click an issue for its full history" padded={false}>
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-800/40">
                  <tr>
                    <th className="px-4 py-2 text-left font-medium">Key</th>
                    <th className="px-4 py-2 text-left font-medium">Summary</th>
                    <th className="px-4 py-2 text-left font-medium">Status</th>
                    <th className="px-4 py-2 text-left font-medium">Assignee</th>
                    <th className="px-4 py-2 text-right font-medium">Pts</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.issues.map((i: any) => (
                    <tr key={i.key} onClick={() => openIssue(i.key)} className="cursor-pointer border-t border-slate-100 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2.5 font-medium">{i.key}</td>
                      <td className="px-4 py-2.5">
                        {i.summary} {i.tag && <Badge tone={TAG[i.tag as keyof typeof TAG].tone} className="ml-1">{TAG[i.tag as keyof typeof TAG].label}</Badge>}
                      </td>
                      <td className="px-4 py-2.5">
                        <Badge tone={i.statusCategory === 'done' ? 'green' : i.statusCategory === 'in_progress' ? 'blue' : 'slate'}>{i.status}</Badge>
                      </td>
                      <td className="px-4 py-2.5 text-slate-500">{i.assignee ?? 'Unassigned'}</td>
                      <td className="px-4 py-2.5 text-right tabular-nums">{i.storyPoints ?? '–'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          </>
        )}
      </div>
    </div>
  );
}
