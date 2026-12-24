import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, Copy, FlaskConical, KeyRound, Plug, RefreshCw, ShieldCheck, Trash2, Webhook } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth, useOrgPath } from '../../lib/auth';
import { useInvalidateOrg, useOrgQuery } from '../../lib/hooks';
import { fmtDate, timeAgo } from '../../lib/format';
import { Badge, Button, Card, Confirm, Empty, ErrorState, Field, Modal, Spinner, useToast } from '../../components/ui';
import { PageHeader } from './People';

const STATUS_TONE: Record<string, 'green' | 'amber' | 'red' | 'blue' | 'slate'> = { connected: 'green', needs_site_selection: 'amber', reauth_required: 'red', error: 'red' };
const OAUTH_MSG: Record<string, [string, 'success' | 'error' | 'info']> = {
  connected: ['Jira connected with OAuth. The first sync has started.', 'success'],
  choose_site: ['Your Atlassian account has several Jira sites. Pick one below.', 'info'],
  denied: ['Jira access was not granted.', 'error'],
  invalid_state: ['The sign-in link expired. Please try again.', 'error'],
  no_sites: ['That Atlassian account has no Jira sites.', 'error'],
  failed: ['Connecting to Jira failed. Please try again.', 'error'],
};

/** Shared by onboarding and the connections page. */
export function ConnectJira({ onDone, compact }: { onDone?: () => void; compact?: boolean }) {
  const path = useOrgPath();
  const toast = useToast();
  const invalidate = useInvalidateOrg();
  const { data } = useOrgQuery<any>('/integrations');
  const [form, setForm] = useState({ siteUrl: '', email: '', apiToken: '', projectKeys: '' });
  const [tokenOpen, setTokenOpen] = useState(false);
  const hasDemo = data?.integrations.some((i: any) => i.auth_type === 'demo');

  const connect = useMutation({
    mutationFn: (b: any) => api(path('/integrations'), { method: 'POST', body: b }),
    onSuccess: () => (toast('success', 'Connected. The first sync is running; dashboards fill in as it finishes.'), setTokenOpen(false), invalidate(), onDone?.()),
    onError: (e) => toast('error', (e as Error).message),
  });
  const oauth = useMutation({
    mutationFn: () => api<{ url: string }>(path('/integrations/oauth/start'), { method: 'POST' }),
    onSuccess: (r) => window.location.assign(r.url),
    onError: (e) => toast('error', (e as Error).message),
  });

  const options = [
    { icon: FlaskConical, title: 'Demo data', text: '6 realistic projects, 3 teams, a year of history. Best way to explore.', action: <Button onClick={() => connect.mutate({ type: 'demo' })} loading={connect.isPending && !tokenOpen} disabled={hasDemo}>{hasDemo ? 'Connected' : 'Use demo data'}</Button> },
    { icon: KeyRound, title: 'Jira API token', text: 'Works on any Jira Cloud site, including the free plan. Takes 2 minutes.', action: <Button variant="secondary" onClick={() => setTokenOpen(true)}>Connect with token</Button> },
    { icon: ShieldCheck, title: 'Atlassian OAuth', text: 'Recommended for companies: users sign in with Atlassian, live webhooks are set up automatically.', action: <Button variant="secondary" onClick={() => oauth.mutate()} loading={oauth.isPending} disabled={data && !data.oauthAvailable} title={data && !data.oauthAvailable ? 'Ask your admin to set ATLASSIAN_CLIENT_ID' : undefined}>Sign in with Atlassian</Button> },
  ];

  return (
    <>
      <div className={compact ? 'grid gap-4 md:grid-cols-3' : 'grid gap-4 lg:grid-cols-3'}>
        {options.map((o) => (
          <div key={o.title} className="card flex flex-col p-5">
            <o.icon className="h-6 w-6 text-brand-600" />
            <h3 className="mt-3 font-semibold">{o.title}</h3>
            <p className="mt-1 flex-1 text-sm text-slate-500">{o.text}</p>
            <div className="mt-4">{o.action}</div>
          </div>
        ))}
      </div>
      <Modal open={tokenOpen} onClose={() => setTokenOpen(false)} title="Connect with a Jira API token">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            const keys = form.projectKeys.split(/[\s,]+/).map((k) => k.trim().toUpperCase()).filter(Boolean);
            connect.mutate({ type: 'api_token', siteUrl: form.siteUrl, email: form.email, apiToken: form.apiToken, ...(keys.length ? { settings: { projectKeys: keys } } : {}) });
          }}
        >
          <Field label="Jira site" hint="For example your-company.atlassian.net">
            <input className="input" required value={form.siteUrl} onChange={(e) => setForm({ ...form, siteUrl: e.target.value })} placeholder="your-company.atlassian.net" />
          </Field>
          <Field label="Atlassian account email">
            <input className="input" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
          </Field>
          <Field label="API token" hint="Create one at id.atlassian.com → Security → API tokens. It's encrypted before it's stored.">
            <input className="input font-mono" type="password" autoComplete="off" required minLength={10} value={form.apiToken} onChange={(e) => setForm({ ...form, apiToken: e.target.value })} />
          </Field>
          <Field label="Only these projects (optional)" hint="Project keys separated by commas. Leave empty to sync every project the account can see.">
            <input className="input" value={form.projectKeys} onChange={(e) => setForm({ ...form, projectKeys: e.target.value })} placeholder="PLAT, WEB" />
          </Field>
          <Button type="submit" className="w-full" loading={connect.isPending}>
            Test and connect
          </Button>
          <p className="text-xs text-slate-500">We check the credentials with Jira before saving anything. Flowmetric only reads from Jira.</p>
        </form>
      </Modal>
    </>
  );
}

export function IntegrationsPage() {
  const { can } = useAuth();
  const path = useOrgPath();
  const toast = useToast();
  const invalidate = useInvalidateOrg();
  const [params, setParams] = useSearchParams();
  const { data, error, refetch } = useOrgQuery<any>('/integrations', { refetchInterval: (q: any) => (q.state.data?.integrations.some((i: any) => i.sync_status === 'running') ? 3000 : false) } as any);
  const [runsFor, setRunsFor] = useState<any>(null);
  const [hookFor, setHookFor] = useState<any>(null);
  const [deleting, setDeleting] = useState<any>(null);
  const runs = useOrgQuery<any[]>(runsFor ? `/integrations/${runsFor.id}/sync-runs` : null);
  const hook = useOrgQuery<any>(hookFor ? `/integrations/${hookFor.id}/webhook` : null);
  const manage = can('integrations:manage');

  useEffect(() => {
    const o = params.get('oauth');
    if (o && OAUTH_MSG[o]) {
      toast(OAUTH_MSG[o][1], OAUTH_MSG[o][0]);
      const p = new URLSearchParams(params);
      p.delete('oauth');
      setParams(p, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const err = (e: unknown) => toast('error', (e as Error).message);
  const sync = useMutation({ mutationFn: ({ id, mode }: any) => api(path(`/integrations/${id}/sync`), { method: 'POST', body: { mode } }), onSuccess: () => (toast('info', 'Sync started'), refetch()), onError: err });
  const test = useMutation({ mutationFn: (id: string) => api<any>(path(`/integrations/${id}/test`), { method: 'POST' }), onSuccess: (r) => (r.ok ? toast('success', `Working. Connected as ${r.account}.`) : toast('error', `Connection failed: ${r.error}`)), onError: err });
  const pickSite = useMutation({ mutationFn: ({ id, cloudId }: any) => api(path(`/integrations/${id}`), { method: 'PATCH', body: { cloudId } }), onSuccess: () => (toast('success', 'Site selected. Syncing now.'), invalidate()), onError: err });
  const del = useMutation({ mutationFn: (id: string) => api(path(`/integrations/${id}`), { method: 'DELETE' }), onSuccess: () => (toast('success', 'Connection removed with all its data'), setDeleting(null), invalidate()), onError: err });

  if (error) return <ErrorState error={error} onRetry={refetch} />;
  if (!data) return <Spinner />;
  return (
    <div>
      <PageHeader title="Jira connections" subtitle="Flowmetric reads issues, sprints and history from Jira, then syncs every 15 minutes and on webhooks." />
      {!data.integrations.length ? (
        manage ? <ConnectJira /> : <Card><Empty icon={<Plug className="h-8 w-8" />} title="No Jira connected yet">Ask an admin to connect Jira.</Empty></Card>
      ) : (
        <div className="space-y-4">
          {data.integrations.map((i: any) => (
            <Card key={i.id}>
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-semibold">{i.name}</h3>
                    <Badge tone={STATUS_TONE[i.status] ?? 'slate'}>{i.status.replace(/_/g, ' ')}</Badge>
                    <Badge tone="violet">{i.auth_type === 'api_token' ? 'API token' : i.auth_type === 'oauth' ? 'OAuth' : 'Demo'}</Badge>
                    {i.sync_status === 'running' && (
                      <Badge tone="blue">
                        <RefreshCw className="mr-1 inline h-3 w-3 animate-spin" />
                        syncing
                      </Badge>
                    )}
                  </div>
                  <div className="mt-1 text-sm text-slate-500">
                    {i.site_url} · {i.project_count} projects · last sync {timeAgo(i.last_sync_at)}
                  </div>
                  {i.last_error && <div className="mt-2 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">{i.last_error}</div>}
                  {i.status === 'needs_site_selection' && manage && (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {(i.settings.pendingSites ?? []).map((s: any) => (
                        <Button key={s.id} size="sm" variant="secondary" onClick={() => pickSite.mutate({ id: i.id, cloudId: s.id })}>
                          {s.url}
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap gap-2">
                  {can('sync:run') && (
                    <>
                      <Button size="sm" variant="secondary" disabled={i.sync_status === 'running'} onClick={() => sync.mutate({ id: i.id, mode: 'incremental' })}>
                        <RefreshCw className="h-3.5 w-3.5" /> Sync now
                      </Button>
                      <Button size="sm" variant="ghost" disabled={i.sync_status === 'running'} onClick={() => sync.mutate({ id: i.id, mode: 'full' })}>
                        Full resync
                      </Button>
                    </>
                  )}
                  {manage && (
                    <Button size="sm" variant="ghost" onClick={() => test.mutate(i.id)} loading={test.isPending && test.variables === i.id}>
                      <CheckCircle2 className="h-3.5 w-3.5" /> Test
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={() => setRunsFor(i)}>
                    History
                  </Button>
                  {manage && i.auth_type === 'api_token' && (
                    <Button size="sm" variant="ghost" onClick={() => setHookFor(i)}>
                      <Webhook className="h-3.5 w-3.5" /> Webhook
                    </Button>
                  )}
                  {manage && (
                    <Button size="sm" variant="ghost" className="text-rose-600" onClick={() => setDeleting(i)} aria-label="Remove connection">
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  )}
                </div>
              </div>
            </Card>
          ))}
          {manage && (
            <details className="card p-5">
              <summary className="cursor-pointer text-sm font-medium">Connect another Jira site</summary>
              <div className="mt-4">
                <ConnectJira compact />
              </div>
            </details>
          )}
        </div>
      )}

      <Modal wide open={!!runsFor} onClose={() => setRunsFor(null)} title={`Sync history: ${runsFor?.name ?? ''}`}>
        {!runs.data ? (
          <Spinner />
        ) : (
          <table className="w-full text-sm">
            <thead className="text-xs text-slate-500">
              <tr>
                {['Started', 'Trigger', 'Mode', 'Status', 'Issues', 'API calls', 'Notes'].map((h) => (
                  <th key={h} className="py-2 text-left font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {runs.data.map((r) => (
                <tr key={r.id} className="border-t border-slate-100 align-top dark:border-slate-800">
                  <td className="py-2">{fmtDate(r.started_at, true)}</td>
                  <td>{r.trigger}</td>
                  <td>{r.mode}</td>
                  <td>
                    <Badge tone={r.status === 'succeeded' ? 'green' : r.status === 'running' ? 'blue' : r.status === 'rate_limited' ? 'amber' : 'red'}>{r.status}</Badge>
                  </td>
                  <td className="tabular-nums">
                    {r.issues_upserted}
                    {r.issues_deleted ? ` / −${r.issues_deleted}` : ''}
                  </td>
                  <td className="tabular-nums">{r.api_calls}</td>
                  <td className="max-w-xs text-xs text-slate-500">{r.error ?? (r.warnings ?? []).join('; ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Modal>

      <Modal open={!!hookFor} onClose={() => setHookFor(null)} title="Live updates with a Jira webhook">
        {!hook.data ? (
          <Spinner />
        ) : (
          <div className="space-y-3 text-sm">
            <p>Ask a Jira admin to add this webhook under <b>Jira settings → System → WebHooks</b>. Without it, Flowmetric still syncs every 15 minutes.</p>
            <div className="flex gap-2">
              <input readOnly className="input font-mono text-xs" value={hook.data.url} onFocus={(e) => e.target.select()} />
              <Button variant="secondary" onClick={() => (navigator.clipboard.writeText(hook.data.url), toast('success', 'Copied'))}>
                <Copy className="h-4 w-4" />
              </Button>
            </div>
            <p className="text-slate-500">Events: {hook.data.events.join(', ')}</p>
            <p className="text-xs text-amber-600">The URL contains a secret. Treat it like a password.</p>
          </div>
        )}
      </Modal>
      <Confirm open={!!deleting} danger title={`Remove ${deleting?.name}?`} confirmLabel="Remove and delete data" loading={del.isPending} onClose={() => setDeleting(null)} onConfirm={() => del.mutate(deleting.id)}>
        All projects, issues, sprints and history synced from this connection are deleted from Flowmetric. Nothing in Jira is changed.
      </Confirm>
    </div>
  );
}
