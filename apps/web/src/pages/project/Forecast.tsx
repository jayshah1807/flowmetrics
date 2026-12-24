import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Dice5 } from 'lucide-react';
import { api } from '../../lib/api';
import { useOrgPath } from '../../lib/auth';
import { fmtDate, fmtNum } from '../../lib/format';
import { Chart } from '../../components/Chart';
import { Button, Card, cx, Field } from '../../components/ui';
import type { ProjectTabProps } from './ProjectPage';

export default function Forecast({ projectId }: ProjectTabProps) {
  const path = useOrgPath();
  const [mode, setMode] = useState<'when' | 'how_many'>('when');
  const [items, setItems] = useState('');
  const [target, setTarget] = useState(new Date(Date.now() + 42 * 864e5).toISOString().slice(0, 10));
  const [history, setHistory] = useState(90);
  const [skipWeekends, setSkipWeekends] = useState(true);

  const run = useMutation({
    mutationFn: () =>
      api(path(`/projects/${projectId}/forecast`), {
        method: 'POST',
        body: mode === 'when' ? { mode, ...(items ? { items: Number(items) } : {}), historyDays: history, skipWeekends } : { mode, targetDate: target, historyDays: history, skipWeekends },
      }),
  });
  const r: any = run.data;

  return (
    <div className="grid gap-6 lg:grid-cols-[340px_1fr]">
      <Card title="Monte Carlo forecast" subtitle="Simulates 10,000 possible futures from your real daily throughput">
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
            {(['when', 'how_many'] as const).map((m) => (
              <button key={m} onClick={() => setMode(m)} className={cx('rounded-md py-1.5 text-sm font-medium transition', mode === m ? 'bg-white shadow-sm dark:bg-slate-900' : 'text-slate-500')}>
                {m === 'when' ? 'When done?' : 'How many by date?'}
              </button>
            ))}
          </div>
          {mode === 'when' ? (
            <Field label="Number of items" hint="Leave empty to use every open item in the project">
              <input className="input" type="number" min={1} max={100000} value={items} onChange={(e) => setItems(e.target.value)} placeholder="All open items" />
            </Field>
          ) : (
            <Field label="Target date">
              <input className="input" type="date" value={target} min={new Date(Date.now() + 864e5).toISOString().slice(0, 10)} onChange={(e) => setTarget(e.target.value)} />
            </Field>
          )}
          <Field label={`History to learn from: ${history} days`}>
            <input type="range" min={14} max={365} step={7} value={history} onChange={(e) => setHistory(Number(e.target.value))} className="w-full accent-brand-600" />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={skipWeekends} onChange={(e) => setSkipWeekends(e.target.checked)} className="accent-brand-600" /> Skip weekends
          </label>
          <Button className="w-full" onClick={() => run.mutate()} loading={run.isPending}>
            <Dice5 className="h-4 w-4" /> Run 10,000 simulations
          </Button>
          {run.error && <p className="text-sm text-rose-600">{(run.error as Error).message}</p>}
          <p className="text-xs text-slate-500">Uses no estimates: it replays real days from your history at random. More history = steadier forecast; recent history = more current.</p>
        </div>
      </Card>

      <div className="space-y-6">
        {!r && <Card><p className="py-16 text-center text-sm text-slate-500">Pick a question and run the forecast.</p></Card>}
        {r?.mode === 'when' && r.impossible && <Card><p className="py-10 text-center text-sm text-amber-600">Nothing was finished in the selected history, so a forecast isn't possible. Try a longer history.</p></Card>}
        {r?.mode === 'when' && !r.impossible && (
          <>
            <div className="grid gap-4 md:grid-cols-3">
              {[
                ['50% likely by', r.p50Date, r.p50Days, 'coin flip'],
                ['85% likely by', r.p85Date, r.p85Days, 'recommended commitment'],
                ['95% likely by', r.p95Date, r.p95Days, 'very safe'],
              ].map(([label, date, days, note], i) => (
                <div key={label as string} className={cx('card p-5', i === 1 && 'ring-2 ring-brand-500')}>
                  <div className="text-xs font-medium uppercase text-slate-500">{label}</div>
                  <div className="mt-1 text-2xl font-semibold">{fmtDate(date as string)}</div>
                  <div className="text-xs text-slate-500">
                    {days} working days · {note}
                  </div>
                </div>
              ))}
            </div>
            <Card title={`Finishing ${fmtNum(r.items)} items: distribution of ${fmtNum(r.runs)} simulations`} subtitle={`Learned from ${r.completedInHistory} items finished in the last ${r.historyDays} days`}>
              <Chart
                ariaLabel="Histogram of simulated working days to finish"
                height={320}
                option={{
                  tooltip: { trigger: 'axis', formatter: (p: any) => `${p[0].name} working days: ${p[0].value} runs` },
                  xAxis: { type: 'category', data: r.histogram.map((h: any) => h.value), name: 'working days' },
                  yAxis: { type: 'value', name: 'runs' },
                  series: [
                    {
                      type: 'bar',
                      data: r.histogram.map((h: any) => ({ value: h.count, itemStyle: { color: h.value <= r.p50Days ? '#10b981' : h.value <= r.p85Days ? '#6366f1' : h.value <= r.p95Days ? '#f59e0b' : '#f43f5e' } })),
                      markLine: { symbol: 'none', label: { formatter: '{b}', fontSize: 10 }, data: [{ name: 'P50', xAxis: String(r.p50Days) }, { name: 'P85', xAxis: String(r.p85Days) }, { name: 'P95', xAxis: String(r.p95Days) }] },
                    },
                  ],
                }}
              />
            </Card>
          </>
        )}
        {r?.mode === 'how_many' && (
          <>
            <div className="grid gap-4 md:grid-cols-3">
              {[
                ['50% chance of at least', r.p50],
                ['85% chance of at least', r.p85],
                ['95% chance of at least', r.p95],
              ].map(([label, n], i) => (
                <div key={label as string} className={cx('card p-5', i === 1 && 'ring-2 ring-brand-500')}>
                  <div className="text-xs font-medium uppercase text-slate-500">{label}</div>
                  <div className="mt-1 text-3xl font-semibold tabular-nums">{n}</div>
                  <div className="text-xs text-slate-500">items by {fmtDate(r.targetDate)}</div>
                </div>
              ))}
            </div>
            <Card title={`Items done by ${fmtDate(r.targetDate)} (${r.workingDays} working days)`} subtitle={`${r.remainingItems} items are open today`}>
              <Chart
                ariaLabel="Histogram of simulated items completed by the target date"
                height={320}
                option={{
                  tooltip: { trigger: 'axis', formatter: (p: any) => `${p[0].name} items: ${p[0].value} runs` },
                  xAxis: { type: 'category', data: r.histogram.map((h: any) => h.value), name: 'items' },
                  yAxis: { type: 'value', name: 'runs' },
                  series: [{ type: 'bar', data: r.histogram.map((h: any) => ({ value: h.count, itemStyle: { color: h.value >= r.p50 ? '#10b981' : h.value >= r.p85 ? '#6366f1' : h.value >= r.p95 ? '#f59e0b' : '#f43f5e' } })) }],
                }}
              />
            </Card>
          </>
        )}
      </div>
    </div>
  );
}
