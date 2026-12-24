import { Fragment, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Check, Lock, Plus, Trash2 } from 'lucide-react';
import { PERMISSION_GROUPS, PERMISSIONS, type Permission } from '@flowmetric/core';
import { api, ApiError } from '../../lib/api';
import { useAuth, useOrgPath } from '../../lib/auth';
import { useInvalidateOrg, useOrgQuery } from '../../lib/hooks';
import { Badge, Button, Card, cx, ErrorState, Field, Modal, Spinner, useToast } from '../../components/ui';
import { PageHeader } from './People';

export function RolesPage() {
  const { can, org } = useAuth();
  const path = useOrgPath();
  const toast = useToast();
  const invalidate = useInvalidateOrg();
  const roles = useOrgQuery<any[]>('/roles');
  const [editing, setEditing] = useState<any>(null);
  const [deleting, setDeleting] = useState<{ role: any; needsReassign?: number; to?: string } | null>(null);
  const mine = org?.permissions ?? [];

  const save = useMutation({
    mutationFn: (r: any) => (r.id ? api(path(`/roles/${r.id}`), { method: 'PATCH', body: { name: r.name, description: r.description, permissions: r.permissions } }) : api(path('/roles'), { method: 'POST', body: { name: r.name, description: r.description, permissions: r.permissions } })),
    onSuccess: () => (toast('success', 'Role saved'), setEditing(null), invalidate('/roles')),
    onError: (e) => toast('error', (e as Error).message),
  });
  const del = useMutation({
    mutationFn: ({ role, to }: { role: any; to?: string }) => api(path(`/roles/${role.id}${to ? `?reassignTo=${to}` : ''}`), { method: 'DELETE' }),
    onSuccess: () => (toast('success', 'Role deleted'), setDeleting(null), invalidate()),
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'role_in_use') setDeleting((d) => d && { ...d, needsReassign: (e.details as any)?.memberCount ?? 1 });
      else toast('error', (e as Error).message);
    },
  });

  if (roles.error) return <ErrorState error={roles.error} />;
  if (!roles.data) return <Spinner />;
  const list = roles.data;

  return (
    <div>
      <PageHeader
        title="Roles & permissions"
        subtitle="Built-in roles cover most teams. Custom roles let you grant exactly what's needed."
        action={can('roles:manage') && <Button onClick={() => setEditing({ name: '', description: '', permissions: ['org:read', 'projects:read', 'metrics:read', 'issues:read'] })}><Plus className="h-4 w-4" /> Custom role</Button>}
      />
      <Card padded={false}>
        <div className="scrollbar-thin overflow-x-auto">
          <table className="w-full min-w-[800px] text-sm">
            <thead className="sticky top-0 bg-slate-50 dark:bg-slate-800/60">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-medium text-slate-500">Permission</th>
                {list.map((r) => (
                  <th key={r.id} className="px-3 py-3 text-center">
                    <div className="font-semibold">{r.name}</div>
                    <div className="text-[11px] font-normal text-slate-500">{r.member_count} member{r.member_count === 1 ? '' : 's'}</div>
                    {!r.is_system && can('roles:manage') && (
                      <div className="mt-1 flex justify-center gap-1">
                        <button className="text-xs text-brand-600 hover:underline" onClick={() => setEditing({ ...r })}>
                          Edit
                        </button>
                        <button className="text-xs text-rose-600 hover:underline" onClick={() => setDeleting({ role: r })}>
                          Delete
                        </button>
                      </div>
                    )}
                    {r.is_system && <Lock className="mx-auto mt-1 h-3 w-3 text-slate-400" aria-label="Built-in role" />}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {PERMISSION_GROUPS.map((g) => (
                <Fragment key={g.name}>
                  <tr>
                    <td colSpan={list.length + 1} className="bg-slate-50/60 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:bg-slate-800/30">
                      {g.name}
                    </td>
                  </tr>
                  {g.permissions.map((p) => (
                    <tr key={p} className="border-t border-slate-100 dark:border-slate-800">
                      <td className="px-4 py-2">
                        <div>{PERMISSIONS[p]}</div>
                        <code className="text-[11px] text-slate-400">{p}</code>
                      </td>
                      {list.map((r) => (
                        <td key={r.id} className="px-3 py-2 text-center">
                          {r.permissions.includes(p) ? <Check className="mx-auto h-4 w-4 text-emerald-500" aria-label="granted" /> : <span className="text-slate-300 dark:text-slate-700">·</span>}
                        </td>
                      ))}
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Modal wide open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? `Edit ${editing.name}` : 'New custom role'} footer={<Button onClick={() => save.mutate(editing)} loading={save.isPending} disabled={!editing?.name?.trim() || !editing?.permissions.length}>Save role</Button>}>
        {editing && (
          <div className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Name">
                <input className="input" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="e.g. Analyst" />
              </Field>
              <Field label="Description">
                <input className="input" value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
              </Field>
            </div>
            <p className="text-xs text-slate-500">Greyed-out permissions are ones you don't have, so you can't grant them.</p>
            <div className="grid gap-4 sm:grid-cols-2">
              {PERMISSION_GROUPS.map((g) => (
                <div key={g.name}>
                  <div className="mb-1 text-xs font-semibold uppercase text-slate-400">{g.name}</div>
                  {g.permissions.map((p: Permission) => {
                    const blocked = !mine.includes(p) || p === 'org:delete';
                    return (
                      <label key={p} className={cx('flex items-start gap-2 rounded px-1 py-1 text-sm', blocked && 'opacity-40')}>
                        <input type="checkbox" className="mt-0.5 accent-brand-600" disabled={blocked} checked={editing.permissions.includes(p)} onChange={(e) => setEditing({ ...editing, permissions: e.target.checked ? [...editing.permissions, p] : editing.permissions.filter((x: string) => x !== p) })} />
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

      <Modal
        open={!!deleting}
        onClose={() => setDeleting(null)}
        title={`Delete ${deleting?.role.name}?`}
        footer={
          <Button variant="danger" loading={del.isPending} disabled={!!deleting?.needsReassign && !deleting?.to} onClick={() => del.mutate({ role: deleting!.role, to: deleting!.to })}>
            <Trash2 className="h-4 w-4" /> Delete role
          </Button>
        }
      >
        {deleting?.needsReassign ? (
          <Field label={`${deleting.needsReassign} member(s) have this role. Move them to:`}>
            <select className="input" value={deleting.to ?? ''} onChange={(e) => setDeleting({ ...deleting, to: e.target.value })}>
              <option value="">Choose a role…</option>
              {list
                .filter((r) => r.id !== deleting.role.id && r.permissions.every((p: string) => mine.includes(p)))
                .map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
            </select>
          </Field>
        ) : (
          <p className="text-sm text-slate-600 dark:text-slate-300">
            This can't be undone. <Badge>{deleting?.role.member_count ?? 0} members</Badge>
          </p>
        )}
      </Modal>
    </div>
  );
}
