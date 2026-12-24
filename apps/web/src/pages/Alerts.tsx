import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { BellRing, FlaskConical, Pencil, Plus, Siren, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth, useOrgPath } from '../lib/auth';
import { useInvalidateOrg, useOrgQuery } from '../lib/hooks';
import { timeAgo } from '../lib/format';
import { Badge, Button, Card, Confirm, Empty, ErrorState, Field, Modal, Spinner, useToast } from '../components/ui';
import { PageHeader } from './settings/People';

const BLANK = { name: '', projectId: '', metric: 'health_score', operator: 'lt', threshold: 60, severity: 'warning', channels: { inApp: true, slackWebhookUrl: '', webhookUrl: '' }, enabled: true, cooldownMinutes: 240 };
const SEV_TONE = { info: 'blue', warning: 'amber', critical: 'red' } as const;

export function AlertsPage() {
  const { can } = useAuth();
  const path = useOrgPath();
  const toast = useToast();
  const invalidate = useInvalidateOrg();
  const rules = useOrgQuery<any[]>('/alerts');
  const metrics = useOrgQuery<any[]>('/alerts/metrics');
  const projects = useOrgQuery<any[]>('/projects');
  const [editing, setEditing] = useState<any>(null);
  const signing = useOrgQuery<any>(can('alerts:manage') && editing ? '/alerts/signing-secret' : null);
  const [deleting, setDeleting] = useState<any>(null);
  const [testResult, setTestResult] = useState<{ rule: any; rows: any[] } | null>(null);
  const manage = can('alerts:manage');
  const metricLabel = (id: string) => metrics.data?.find((m) => m.id === id)?.label ?? id;
  const err = (e: unknown) => toast('error', (e as Error).message);

  const save = useMutation({
    mutationFn: (r: any) => {
      const b = { name: r.name, projectId: r.projectId || null, metric: r.metric, operator: r.operator, threshold: Number(r.threshold), severity: r.severity, enabled: r.enabled, cooldownMinutes: Number(r.cooldownMinutes), channels: { inApp: r.channels.inApp, slackWebhookUrl: r.channels.slackWebhookUrl || '', webhookUrl: r.channels.webhookUrl || '' } };
      return r.id ? api(path(`/alerts/${r.id}`), { method: 'PATCH', body: b }) : api(path('/alerts'), { method: 'POST', body: b });
    },
    onSuccess: () => (toast('success', 'Alert saved'), setEditing(null), invalidate('/alerts')),
    onError: err,
  });
  const toggle = useMutation({ mutationFn: (r: any) => api(path(`/alerts/${r.id}`), { method: 'PATCH', body: { enabled: !r.enabled } }), onSuccess: () => invalidate('/alerts'), onError: err });
  const del = useMutation({ mutationFn: (id: string) => api(path(`/alerts/${id}`), { method: 'DELETE' }), onSuccess: () => (setDeleting(null), invalidate('/alerts')), onError: err });
  const test = useMutation({ mutationFn: (r: any) => api<any[]>(path(`/alerts/${r.id}/test`), { method: 'POST' }).then((rows) => ({ rule: r, rows })), onSuccess: setTestResult, onError: err });
  const evaluate = useMutation({ mutationFn: () => api<any>(path('/alerts/evaluate'), { method: 'POST' }), onSuccess: (r) => (toast('info', `Checked all rules: ${(r as any[]).filter((x) => x.triggered).length} alert(s) fired.`), invalidate()), onError: err });

  if (rules.error) return <ErrorState error={rules.error} />;
  if (!rules.data) return <Spinner />;
  return (
    <div>
      <PageHeader
        title="Alerts"
        subtitle="Get told when a project drifts, in the app, in Slack or by webhook. Rules are checked after every sync."
        action={
          manage && (
            <div className="flex gap-2">
              <Button variant="secondary" onClick={() => evaluate.mutate()} loading={evaluate.isPending}>
                <BellRing className="h-4 w-4" /> Check now
              </Button>
              <Button onClick={() => setEditing({ ...BLANK, channels: { ...BLANK.channels } })}>
                <Plus className="h-4 w-4" /> New rule
              </Button>
            </div>
          )
        }
      />
      {!rules.data.length ? (
        <Card><Empty icon={<Siren className="h-8 w-8" />} title="No alert rules">Create a rule like "health score below 60" to get notified automatically.</Empty></Card>
      ) : (
        <Card padded={false}>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-800/40">
              <tr>
                {['Rule', 'Condition', 'Scope', 'Channels', 'Last fired', ''].map((h) => (
                  <th key={h} className="px-4 py-2.5 text-left font-medium">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rules.data.map((r) => (
                <tr key={r.id} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2 font-medium">
                      {r.name} <Badge tone={SEV_TONE[r.severity as keyof typeof SEV_TONE]}>{r.severity}</Badge>
                      {!r.enabled && <Badge>paused</Badge>}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {metricLabel(r.metric)} {r.operator === 'lt' ? '<' : '>'} <b>{Number(r.threshold)}</b>
                  </td>
                  <td className="px-4 py-3">{r.project_key ? <Badge tone="violet">{r.project_key}</Badge> : <span className="text-slate-500">All projects</span>}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">{[r.channels.inApp && 'In-app', (r.channels.slackWebhookUrl || r.channels.slack) && 'Slack', (r.channels.webhookUrl || r.channels.webhook) && 'Webhook'].filter(Boolean).join(', ')}</td>
                  <td className="px-4 py-3 text-xs text-slate-500">{timeAgo(r.last_triggered_at)}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-right">
                    {manage && (
                      <>
                        <Button size="sm" variant="ghost" onClick={() => test.mutate(r)} title="Dry run on current data" loading={test.isPending && test.variables?.id === r.id}>
                          <FlaskConical className="h-3.5 w-3.5" />
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => toggle.mutate(r)}>
                          {r.enabled ? 'Pause' : 'Resume'}
                        </Button>
                        <Button size="sm" variant="ghost" aria-label="Edit" onClick={() => setEditing({ ...r, projectId: r.project_id ?? '', threshold: Number(r.threshold), cooldownMinutes: r.cooldown_minutes, channels: { inApp: r.channels.inApp, slackWebhookUrl: r.channels.slackWebhookUrl ?? '', webhookUrl: r.channels.webhookUrl ?? '' } })}>
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button size="sm" variant="ghost" aria-label="Delete" className="text-rose-600" onClick={() => setDeleting(r)}>
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? 'Edit alert rule' : 'New alert rule'} footer={<Button onClick={() => save.mutate(editing)} loading={save.isPending} disabled={!editing?.name?.trim()}>Save rule</Button>}>
        {editing && (
          <div className="space-y-4">
            <Field label="Name">
              <input className="input" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="Health dropped" />
            </Field>
            <div className="grid grid-cols-[1fr_auto_100px] items-end gap-2">
              <Field label="When">
                <select className="input" value={editing.metric} onChange={(e) => setEditing({ ...editing, metric: e.target.value })}>
                  {metrics.data?.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </Field>
              <select aria-label="Operator" className="input mb-0 w-auto" value={editing.operator} onChange={(e) => setEditing({ ...editing, operator: e.target.value })}>
                <option value="lt">is below</option>
                <option value="gt">is above</option>
              </select>
              <input aria-label="Threshold" className="input" type="number" value={editing.threshold} onChange={(e) => setEditing({ ...editing, threshold: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Project">
                <select className="input" value={editing.projectId} onChange={(e) => setEditing({ ...editing, projectId: e.target.value })}>
                  <option value="">All projects I can see</option>
                  {projects.data?.map((p) => <option key={p.id} value={p.id}>{p.key} · {p.name}</option>)}
                </select>
              </Field>
              <Field label="Severity">
                <select className="input" value={editing.severity} onChange={(e) => setEditing({ ...editing, severity: e.target.value })}>
                  <option value="info">Info</option>
                  <option value="warning">Warning</option>
                  <option value="critical">Critical</option>
                </select>
              </Field>
            </div>
            <Field label="Don't repeat for (minutes)" hint="Stops the same alert firing on every sync">
              <input className="input" type="number" min={5} max={10080} value={editing.cooldownMinutes} onChange={(e) => setEditing({ ...editing, cooldownMinutes: e.target.value })} />
            </Field>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="accent-brand-600" checked={editing.channels.inApp} onChange={(e) => setEditing({ ...editing, channels: { ...editing.channels, inApp: e.target.checked } })} /> Notify in the app
            </label>
            <Field label="Slack incoming webhook (optional)" hint="https://hooks.slack.com/services/…">
              <input className="input font-mono text-xs" value={editing.channels.slackWebhookUrl} onChange={(e) => setEditing({ ...editing, channels: { ...editing.channels, slackWebhookUrl: e.target.value } })} />
            </Field>
            <Field label="Generic webhook (optional)" hint="We POST JSON with X-Flowmetric-Timestamp and X-Flowmetric-Signature = sha256=HMAC(secret, timestamp.body)">
              <input className="input font-mono text-xs" value={editing.channels.webhookUrl} onChange={(e) => setEditing({ ...editing, channels: { ...editing.channels, webhookUrl: e.target.value } })} />
            </Field>
            {editing.channels.webhookUrl && signing.data && (
              <Field label="Signing secret (keep private)">
                <input readOnly className="input font-mono text-xs" value={signing.data.secret} onFocus={(e) => e.target.select()} />
              </Field>
            )}
          </div>
        )}
      </Modal>

      <Modal open={!!testResult} onClose={() => setTestResult(null)} title={`Dry run: ${testResult?.rule.name ?? ''}`}>
        <p className="mb-3 text-sm text-slate-500">Current values. Nothing was sent.</p>
        <ul className="divide-y divide-slate-100 text-sm dark:divide-slate-800">
          {testResult?.rows.map((r) => (
            <li key={r.projectKey} className="flex items-center justify-between py-2">
              <span className="font-medium">{r.projectKey}</span>
              <span className="tabular-nums">{r.value ?? 'n/a'}</span>
              {r.wouldTrigger ? <Badge tone="red">would fire</Badge> : <Badge tone="green">ok</Badge>}
            </li>
          ))}
        </ul>
      </Modal>
      <Confirm open={!!deleting} danger title={`Delete "${deleting?.name}"?`} confirmLabel="Delete" loading={del.isPending} onClose={() => setDeleting(null)} onConfirm={() => del.mutate(deleting.id)}>
        Past notifications stay; no new ones will be sent.
      </Confirm>
    </div>
  );
}
