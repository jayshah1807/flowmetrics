import { useOrgQuery } from '../../lib/hooks';
import { fmtNum } from '../../lib/format';
import { Chart } from '../../components/Chart';
import { LevelBadge, ScoreRing } from '../../components/brand';
import { Badge, Card, ErrorState, Spinner } from '../../components/ui';
import type { ProjectTabProps } from './ProjectPage';

export default function Backlog({ projectId, drill, openIssue }: ProjectTabProps) {
  const { data: b, error } = useOrgQuery<any>(`/projects/${projectId}/backlog`);
  if (error) return <ErrorState error={error} />;
  if (!b) return <Spinner />;
  const ruleById = new Map(b.rules.map((r: any) => [r.id, r]));
  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Backlog readiness" subtitle="Average weighted score of every open issue">
          <div className="flex items-center gap-6">
            <ScoreRing score={b.score} size={112} label="Backlog health" />
            <dl className="space-y-2 text-sm">
              <div>
                <dt className="text-xs text-slate-500">Open issues</dt>
                <dd className="font-semibold">{fmtNum(b.openIssues)}</dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Fully ready</dt>
                <dd className="font-semibold">
                  {fmtNum(b.readyIssues)} ({b.readyPct}%)
                </dd>
              </div>
              <div>
                <dt className="text-xs text-slate-500">Ready story points</dt>
                <dd className="font-semibold">{fmtNum(b.readyPoints)}</dd>
              </div>
            </dl>
          </div>
        </Card>
        <Card title="What's missing" subtitle="Click a bar to list those issues" className="lg:col-span-2">
          <Chart
            ariaLabel="Share of open issues with each readiness problem"
            height={260}
            onClick={(p) => p.data?.id && drill({ problem: p.data.id, status: 'todo' })}
            option={{
              tooltip: { trigger: 'axis', formatter: (p: any) => `${p[0].name}: <b>${p[0].data.count}</b> issues (${p[0].value}%)` },
              grid: { left: 170, right: 40 },
              xAxis: { type: 'value', max: 100, axisLabel: { formatter: '{value}%' } },
              yAxis: { type: 'category', data: b.byRule.map((r: any) => r.label), inverse: true },
              series: [{ type: 'bar', data: b.byRule.map((r: any) => ({ value: r.pct, count: r.count, id: r.id, itemStyle: { color: r.severity === 'high' ? '#f43f5e' : r.severity === 'medium' ? '#f59e0b' : '#94a3b8', borderRadius: [0, 6, 6, 0] } })), label: { show: true, position: 'right', formatter: '{c}%', fontSize: 11 } }],
            }}
          />
        </Card>
      </div>
      <Card title="Fix these first" subtitle="Lowest-scoring open issues" padded={false}>
        <table className="w-full text-sm">
          <tbody>
            {b.worst.map((t: any) => (
              <tr key={t.key} onClick={() => openIssue(t.key)} className="cursor-pointer border-t border-slate-100 first:border-0 hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/40">
                <td className="w-16 px-4 py-3">
                  <LevelBadge score={t.score} />
                </td>
                <td className="px-2 py-3">
                  <div className="font-medium">
                    {t.key} <span className="font-normal text-slate-600 dark:text-slate-300">{t.summary}</span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {t.problems.map((p: string) => (
                      <Badge key={p} tone={(ruleById.get(p) as any)?.severity === 'high' ? 'red' : (ruleById.get(p) as any)?.severity === 'medium' ? 'amber' : 'slate'}>
                        {(ruleById.get(p) as any)?.label ?? p}
                      </Badge>
                    ))}
                  </div>
                </td>
                <td className="px-4 py-3 text-right text-xs text-slate-500">{t.assignee ?? 'Unassigned'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card title="How the score works">
        <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {b.rules.map((r: any) => (
            <div key={r.id} className="rounded-lg border border-slate-200 p-3 dark:border-slate-700">
              <div className="flex items-center justify-between font-medium">
                {r.label} <span className="text-xs text-slate-400">weight {r.weight}</span>
              </div>
              <p className="mt-1 text-xs text-slate-500">{r.hint}</p>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
