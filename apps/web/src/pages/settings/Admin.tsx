import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useInfiniteQuery, useMutation } from '@tanstack/react-query';
import { Copy, Download, KeyRound, Plus } from 'lucide-react';
import { PERMISSION_GROUPS, PERMISSIONS } from '@flowmetric/core';
import { api, download } from '../../lib/api';
import { useAuth, useOrgPath } from '../../lib/auth';
import { useDebounced, useInvalidateOrg, useOrgQuery } from '../../lib/hooks';
import { fmtDate, timeAgo } from '../../lib/format';
import { Badge, Button, Card, Confirm, Empty, ErrorState, Field, Modal, Spinner, useToast } from '../../components/ui';
import { PageHeader } from './People';

const KEY_FORBIDDEN = ['org:delete', 'apikeys:manage', 'roles:manage', 'members:update', 'members:remove'];

export function ApiKeysPage() {
  const { org } = useAuth();
  const path = useOrgPath();
  const toast = useToast();
  const invalidate = useInvalidateOrg();
  const keys = useOrgQuery<any[]>('/api-keys');
  const [form, setForm] = useState<any>(null);
  const [created, setCreated] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<any>(null);
  const mine = org?.permissions ?? [];

  const create = useMutation({
    mutationFn: () => api<any>(path('/api-keys'), { method: 'POST', body: { name: form.name, permissions: form.permissions, expiresInDays: form.expires === 'never' ? null : Number(form.expires) } }),
    onSuccess: (r) => (setCreated(r.key), setForm(null), invalidate('/api-keys')),
    onError: (e) => toast('error', (e as Error).message),
  });
  const revoke = useMutation({ mutationFn: (id: string) => api(path(`/api-keys/${id}`), { method: 'DELETE' }), onSuccess: () => (setRevoking(null), invalidate('/api-keys')), onError: (e) => toast('error', (e as Error).message) });

  if (keys.error) return <ErrorState error={keys.error} />;
  if (!keys.data) return <Spinner />;
  return (
    <div>
      <PageHeader title="API keys" subtitle="For scripts, BI tools and CI. Send as: Authorization: Bearer fm_live_…" action={<Button onClick={() => setForm({ name: '', permissions: ['projects:read', 'metrics:read'], expires: '90' })}><Plus className="h-4 w-4" /> New key</Button>} />
      {!keys.data.length ? (
        <Card><Empty icon={<KeyRound className="h-8 w-8" />} title="No API keys">Keys are read-only by default and can never do more than the person who made them.</Empty></Card>
      ) : (
        <Card padded={false}>
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-800/40">
              <tr>{['Name', 'Key', 'Permissions', 'Last used', 'Expires', ''].map((h) => <th key={h} className="px-4 py-2.5 text-left font-medium">{h}</th>)}</tr>
            </thead>
            <tbody>
              {keys.data.map((k) => {
                const expired = k.expires_at && Date.parse(k.expires_at) < Date.now();
                return (
                  <tr key={k.id} className="border-t border-slate-100 dark:border-slate-800">
                    <td className="px-4 py-3">
                      <div className="font-medium">{k.name}</div>
                      <div className="text-xs text-slate-500">by {k.created_by ?? '–'} · {fmtDate(k.created_at)}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs">fm_live_{k.prefix}_••••</td>
                    <td className="max-w-xs px-4 py-3 text-xs text-slate-500">{k.permissions.join(', ')}</td>
                    <td className="px-4 py-3 text-xs text-slate-500">{timeAgo(k.last_used_at)}</td>
                    <td className="px-4 py-3">{k.revoked_at ? <Badge tone="red">revoked</Badge> : expired ? <Badge tone="amber">expired</Badge> : <span className="text-xs text-slate-500">{k.expires_at ? fmtDate(k.expires_at) : 'Never'}</span>}</td>
                    <td className="px-4 py-3 text-right">{!k.revoked_at && <Button size="sm" variant="ghost" className="text-rose-600" onClick={() => setRevoking(k)}>Revoke</Button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
      <Modal wide open={!!form} onClose={() => setForm(null)} title="New API key" footer={<Button onClick={() => create.mutate()} loading={create.isPending} disabled={!form?.name?.trim() || !form?.permissions.length}>Create key</Button>}>
        {form && (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Name"><input className="input" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Looker export" /></Field>
              <Field label="Expires">
                <select className="input" value={form.expires} onChange={(e) => setForm({ ...form, expires: e.target.value })}>
                  <option value="30">In 30 days</option>
                  <option value="90">In 90 days</option>
                  <option value="365">In 1 year</option>
                  <option value="never">Never (not recommended)</option>
                </select>
              </Field>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {PERMISSION_GROUPS.map((g) => (
                <div key={g.name}>
                  <div className="mb-1 text-xs font-semibold uppercase text-slate-400">{g.name}</div>
                  {g.permissions.map((p) => {
                    const blocked = !mine.includes(p) || KEY_FORBIDDEN.includes(p);
                    return (
                      <label key={p} className={`flex items-center gap-2 py-0.5 text-sm ${blocked ? 'opacity-40' : ''}`}>
                        <input type="checkbox" className="accent-brand-600" disabled={blocked} checked={form.permissions.includes(p)} onChange={(e) => setForm({ ...form, permissions: e.target.checked ? [...form.permissions, p] : form.permissions.filter((x: string) => x !== p) })} />
                        {PERMISSIONS[p]}
                      </label>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>
      <Modal open={!!created} onClose={() => setCreated(null)} title="Copy your key now">
        <p className="mb-3 text-sm text-amber-600">This is the only time the full key is shown. We store only a hash of it.</p>
        <div className="flex gap-2">
          <input readOnly className="input font-mono text-xs" value={created ?? ''} onFocus={(e) => e.target.select()} />
          <Button variant="secondary" onClick={() => (navigator.clipboard.writeText(created!), toast('success', 'Copied'))}><Copy className="h-4 w-4" /></Button>
        </div>
      </Modal>
      <Confirm open={!!revoking} danger title={`Revoke "${revoking?.name}"?`} confirmLabel="Revoke" loading={revoke.isPending} onClose={() => setRevoking(null)} onConfirm={() => revoke.mutate(revoking.id)}>
        Anything using this key stops working immediately.
      </Confirm>
    </div>
  );
}

export function AuditPage() {
  const { org, can } = useAuth();
  const toast = useToast();
  const [action, setAction] = useState('');
  const [actor, setActor] = useState('');
  const da = useDebounced(action);
  const dac = useDebounced(actor);
  const qs = new URLSearchParams({ ...(da ? { action: da } : {}), ...(dac ? { actor: dac } : {}) }).toString();
  const q = useInfiniteQuery({
    queryKey: ['org', org?.id, '/audit', qs],
    queryFn: ({ pageParam, signal }) => api<any>(`/orgs/${org!.id}/audit?${qs}${pageParam ? `&cursor=${pageParam}` : ''}`, { signal }),
    initialPageParam: '',
    getNextPageParam: (l: any) => l.nextCursor ?? undefined,
    enabled: !!org,
  });
  const items = q.data?.pages.flatMap((p: any) => p.items) ?? [];
  return (
    <div>
      <PageHeader
        title="Audit log"
        subtitle="Every sign-in, permission change, connection and export. Kept for compliance reviews."
        action={can('exports:create') && <Button variant="secondary" onClick={() => download(`/orgs/${org!.id}/audit.csv?${qs}`, 'audit-log.csv').catch((e) => toast('error', e.message))}><Download className="h-4 w-4" /> Export CSV</Button>}
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <input className="input w-60" placeholder="Action starts with… (e.g. member.)" value={action} onChange={(e) => setAction(e.target.value)} aria-label="Filter by action" />
        <input className="input w-60" placeholder="Who" value={actor} onChange={(e) => setActor(e.target.value)} aria-label="Filter by actor" />
      </div>
      <Card padded={false}>
        {q.error && <ErrorState error={q.error} />}
        {q.isLoading && <Spinner />}
        {!q.isLoading && !items.length && <Empty title="No matching events" />}
        {!!items.length && (
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-800/40">
              <tr>{['When', 'Who', 'Action', 'Target', 'Details', 'IP'].map((h) => <th key={h} className="px-4 py-2.5 text-left font-medium">{h}</th>)}</tr>
            </thead>
            <tbody>
              {items.map((e: any) => (
                <tr key={e.id} className="border-t border-slate-100 align-top dark:border-slate-800">
                  <td className="whitespace-nowrap px-4 py-2.5 text-xs">{fmtDate(e.created_at, true)}</td>
                  <td className="px-4 py-2.5">{e.actor_name ?? e.actor_type} {e.actor_type !== 'user' && <Badge>{e.actor_type}</Badge>}</td>
                  <td className="px-4 py-2.5"><code className="text-xs">{e.action}</code></td>
                  <td className="px-4 py-2.5 text-xs text-slate-500">{e.target_type}</td>
                  <td className="max-w-sm truncate px-4 py-2.5 font-mono text-[11px] text-slate-500" title={JSON.stringify(e.metadata)}>{Object.keys(e.metadata ?? {}).length ? JSON.stringify(e.metadata) : ''}</td>
                  <td className="px-4 py-2.5 text-xs text-slate-500">{e.ip}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {q.hasNextPage && (
          <div className="flex justify-center border-t border-slate-100 p-3 dark:border-slate-800">
            <Button size="sm" variant="secondary" onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage}>Load older</Button>
          </div>
        )}
      </Card>
    </div>
  );
}

export function OrganizationPage() {
  const { can, org, reload, setOrgId, me } = useAuth();
  const path = useOrgPath();
  const toast = useToast();
  const nav = useNavigate();
  const { data, error } = useOrgQuery<any>('');
  const [name, setName] = useState<string | null>(null);
  const [range, setRange] = useState<number | null>(null);
  const [delOpen, setDelOpen] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [newOrg, setNewOrg] = useState('');

  const save = useMutation({ mutationFn: () => api(path(''), { method: 'PATCH', body: { ...(name ? { name } : {}), settings: { defaultRangeDays: range ?? data.settings.defaultRangeDays ?? 90 } } }), onSuccess: () => (toast('success', 'Saved'), reload()), onError: (e) => toast('error', (e as Error).message) });
  const del = useMutation({
    mutationFn: () => api(path(''), { method: 'DELETE', body: { confirmName } }),
    onSuccess: async () => {
      await reload();
      const other = me?.organizations.find((o) => o.id !== org?.id);
      if (other) setOrgId(other.id);
      nav('/');
    },
    onError: (e) => toast('error', (e as Error).message),
  });
  const create = useMutation({ mutationFn: () => api<any>('/orgs', { method: 'POST', body: { name: newOrg } }), onSuccess: async (o) => (await reload(), setOrgId(o.id), nav('/onboarding')), onError: (e) => toast('error', (e as Error).message) });

  if (error) return <ErrorState error={error} />;
  if (!data) return <Spinner />;
  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title="Organization" subtitle={`${data.member_count} members · ${data.project_count} projects · created ${fmtDate(data.created_at)}`} />
      <Card title="General">
        <div className="space-y-4">
          <Field label="Name"><input className="input" disabled={!can('org:update')} value={name ?? data.name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Default date range (days)"><input className="input" type="number" min={7} max={365} disabled={!can('org:update')} value={range ?? data.settings.defaultRangeDays ?? 90} onChange={(e) => setRange(Number(e.target.value))} /></Field>
          <Field label="Organization ID" hint="Used in API URLs"><input className="input font-mono text-xs" readOnly value={data.id} /></Field>
          {can('org:update') && <Button onClick={() => save.mutate()} loading={save.isPending}>Save</Button>}
        </div>
      </Card>
      <Card title="Create another organization" subtitle="For a separate company or client. Data never mixes between organizations.">
        <form className="flex gap-2" onSubmit={(e) => (e.preventDefault(), create.mutate())}>
          <input className="input" placeholder="Organization name" value={newOrg} onChange={(e) => setNewOrg(e.target.value)} minLength={2} required />
          <Button type="submit" loading={create.isPending}>Create</Button>
        </form>
      </Card>
      {can('org:delete') && (
        <Card title="Danger zone">
          <div className="flex items-center justify-between gap-4">
            <p className="text-sm text-slate-500">Deletes the organization, every connection, project, member link, key and log. This can't be undone.</p>
            <Button variant="danger" onClick={() => setDelOpen(true)}>Delete organization</Button>
          </div>
        </Card>
      )}
      <Modal open={delOpen} onClose={() => setDelOpen(false)} title="Delete organization" footer={<Button variant="danger" disabled={confirmName !== data.name} loading={del.isPending} onClick={() => del.mutate()}>Delete forever</Button>}>
        <Field label={`Type "${data.name}" to confirm`}><input className="input" value={confirmName} onChange={(e) => setConfirmName(e.target.value)} /></Field>
      </Modal>
    </div>
  );
}
