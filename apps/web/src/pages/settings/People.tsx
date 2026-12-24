import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Copy, MailPlus, Plus, Trash2, UserMinus, Users } from 'lucide-react';
import { api } from '../../lib/api';
import { useAuth, useOrgPath } from '../../lib/auth';
import { useInvalidateOrg, useOrgQuery } from '../../lib/hooks';
import { fmtDate, timeAgo } from '../../lib/format';
import { Badge, Button, Card, Confirm, Empty, ErrorState, Field, Modal, Spinner, useToast } from '../../components/ui';

export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-semibold">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

export function MembersPage() {
  const { can, me, org } = useAuth();
  const path = useOrgPath();
  const toast = useToast();
  const invalidate = useInvalidateOrg();
  const members = useOrgQuery<any[]>('/members');
  const roles = useOrgQuery<any[]>('/roles', { enabled: can('roles:read') });
  const invites = useOrgQuery<any[]>(can('members:invite') ? '/invitations' : null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [roleId, setRoleId] = useState('');
  const [link, setLink] = useState('');
  const [removing, setRemoving] = useState<any>(null);

  const myPerms = org?.permissions ?? [];
  const grantable = (roles.data ?? []).filter((r) => r.permissions.every((p: string) => myPerms.includes(p)) && (r.key !== 'owner' || org?.role_key === 'owner'));

  const err = (e: unknown) => toast('error', (e as Error).message);
  const invite = useMutation({
    mutationFn: () => api(path('/invitations'), { method: 'POST', body: { email, roleId } }),
    onSuccess: (r: any) => {
      setLink(r.inviteUrl);
      invalidate('/invitations');
    },
    onError: err,
  });
  const update = useMutation({
    mutationFn: ({ userId, body }: { userId: string; body: any }) => api(path(`/members/${userId}`), { method: 'PATCH', body }),
    onSuccess: () => (toast('success', 'Member updated'), invalidate('/members')),
    onError: err,
  });
  const remove = useMutation({
    mutationFn: (userId: string) => api(path(`/members/${userId}`), { method: 'DELETE' }),
    onSuccess: () => (toast('success', 'Member removed'), setRemoving(null), invalidate('/members')),
    onError: err,
  });
  const revokeInvite = useMutation({ mutationFn: (id: string) => api(path(`/invitations/${id}`), { method: 'DELETE' }), onSuccess: () => invalidate('/invitations'), onError: err });

  if (members.error) return <ErrorState error={members.error} />;
  if (!members.data) return <Spinner />;
  return (
    <div>
      <PageHeader
        title="Members"
        subtitle={`${members.data.length} people in ${org?.name}`}
        action={
          can('members:invite') && (
            <Button onClick={() => (setInviteOpen(true), setLink(''), setEmail(''), setRoleId(grantable.find((r) => r.key === 'member')?.id ?? grantable[0]?.id ?? ''))}>
              <MailPlus className="h-4 w-4" /> Invite
            </Button>
          )
        }
      />
      <Card padded={false}>
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-800/40">
            <tr>
              {['Name', 'Role', 'Teams', 'Status', 'Last sign-in', ''].map((h) => (
                <th key={h} className="px-4 py-2.5 text-left font-medium">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {members.data.map((m) => {
              const isMe = m.id === me?.user.id;
              const editable = can('members:update') && !isMe && (m.role_key !== 'owner' || org?.role_key === 'owner');
              return (
                <tr key={m.id} className="border-t border-slate-100 dark:border-slate-800">
                  <td className="px-4 py-3">
                    <div className="font-medium">
                      {m.name} {isMe && <Badge tone="violet">you</Badge>}
                    </div>
                    <div className="text-xs text-slate-500">{m.email}</div>
                  </td>
                  <td className="px-4 py-3">
                    {editable ? (
                      <select aria-label={`Role for ${m.name}`} className="input w-auto py-1" value={m.role_id} onChange={(e) => update.mutate({ userId: m.id, body: { roleId: e.target.value } })}>
                        {(roles.data ?? []).map((r) => (
                          <option key={r.id} value={r.id} disabled={!grantable.some((g) => g.id === r.id)}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <Badge tone={m.role_key === 'owner' ? 'violet' : 'slate'}>{m.role_name}</Badge>
                    )}
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500">{m.teams.map((t: any) => t.name).join(', ') || '–'}</td>
                  <td className="px-4 py-3">
                    <Badge tone={m.status === 'active' ? 'green' : 'amber'}>{m.status}</Badge>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-500">{timeAgo(m.last_login_at)}</td>
                  <td className="px-4 py-3 text-right">
                    {editable && (
                      <Button variant="ghost" size="sm" onClick={() => update.mutate({ userId: m.id, body: { status: m.status === 'active' ? 'suspended' : 'active' } })}>
                        {m.status === 'active' ? 'Suspend' : 'Reactivate'}
                      </Button>
                    )}
                    {((can('members:remove') && !isMe && (m.role_key !== 'owner' || org?.role_key === 'owner')) || isMe) && (
                      <Button variant="ghost" size="sm" className="text-rose-600" onClick={() => setRemoving(m)}>
                        <UserMinus className="h-3.5 w-3.5" /> {isMe ? 'Leave' : 'Remove'}
                      </Button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>

      {can('members:invite') && !!invites.data?.length && (
        <Card title="Pending invitations" className="mt-6" padded={false}>
          <ul>
            {invites.data.map((i) => (
              <li key={i.id} className="flex items-center justify-between border-t border-slate-100 px-4 py-3 text-sm first:border-0 dark:border-slate-800">
                <div>
                  <span className="font-medium">{i.email}</span> <span className="text-slate-500">as {i.role_name}</span>
                  <div className="text-xs text-slate-500">
                    {i.expired ? <span className="text-rose-600">Expired</span> : `Expires ${fmtDate(i.expires_at)}`} · invited by {i.invited_by ?? '–'}
                  </div>
                </div>
                <Button variant="ghost" size="sm" onClick={() => revokeInvite.mutate(i.id)}>
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Modal open={inviteOpen} onClose={() => setInviteOpen(false)} title="Invite a member">
        {link ? (
          <div className="space-y-3">
            <p className="text-sm text-slate-600 dark:text-slate-300">Share this one-time link with {email}. It expires in 7 days and only works for that email.</p>
            <div className="flex gap-2">
              <input readOnly className="input font-mono text-xs" value={link} onFocus={(e) => e.target.select()} />
              <Button variant="secondary" onClick={() => (navigator.clipboard.writeText(link), toast('success', 'Link copied'))}>
                <Copy className="h-4 w-4" />
              </Button>
            </div>
          </div>
        ) : (
          <form className="space-y-4" onSubmit={(e) => (e.preventDefault(), invite.mutate())}>
            <Field label="Email">
              <input className="input" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
            </Field>
            <Field label="Role" hint="You can only give roles with permissions you have yourself.">
              <select className="input" value={roleId} onChange={(e) => setRoleId(e.target.value)} required>
                {grantable.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </Field>
            <Button type="submit" className="w-full" loading={invite.isPending}>
              Create invitation link
            </Button>
          </form>
        )}
      </Modal>
      <Confirm open={!!removing} danger title={removing?.id === me?.user.id ? 'Leave organization?' : `Remove ${removing?.name}?`} confirmLabel={removing?.id === me?.user.id ? 'Leave' : 'Remove'} loading={remove.isPending} onClose={() => setRemoving(null)} onConfirm={() => remove.mutate(removing.id)}>
        They lose access immediately. Their API keys are revoked and they are removed from all teams.
      </Confirm>
    </div>
  );
}

export function TeamsPage() {
  const { can } = useAuth();
  const path = useOrgPath();
  const toast = useToast();
  const invalidate = useInvalidateOrg();
  const teams = useOrgQuery<any[]>('/teams');
  const members = useOrgQuery<any[]>(can('members:read') ? '/members' : null);
  const [editing, setEditing] = useState<any>(null);
  const [deleting, setDeleting] = useState<any>(null);

  const save = useMutation({
    mutationFn: async (t: any) => {
      const saved: any = t.id ? await api(path(`/teams/${t.id}`), { method: 'PATCH', body: { name: t.name, description: t.description } }) : await api(path('/teams'), { method: 'POST', body: { name: t.name, description: t.description } });
      await api(path(`/teams/${saved.id}/members`), { method: 'PUT', body: { userIds: t.memberIds } });
    },
    onSuccess: () => (toast('success', 'Team saved'), setEditing(null), invalidate()),
    onError: (e) => toast('error', (e as Error).message),
  });
  const del = useMutation({ mutationFn: (id: string) => api(path(`/teams/${id}`), { method: 'DELETE' }), onSuccess: () => (setDeleting(null), invalidate()), onError: (e) => toast('error', (e as Error).message) });

  if (teams.error) return <ErrorState error={teams.error} />;
  if (!teams.data) return <Spinner />;
  return (
    <div>
      <PageHeader title="Teams" subtitle="Teams own projects. Members and viewers only see projects of their teams." action={can('teams:manage') && <Button onClick={() => setEditing({ name: '', description: '', memberIds: [] })}><Plus className="h-4 w-4" /> New team</Button>} />
      {!teams.data.length && <Card><Empty icon={<Users className="h-8 w-8" />} title="No teams yet">Create teams, then give each project an owning team on its Settings tab.</Empty></Card>}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {teams.data.map((t) => (
          <Card
            key={t.id}
            title={t.name}
            subtitle={t.description}
            action={
              can('teams:manage') && (
                <div className="flex gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setEditing({ ...t, memberIds: t.members.map((m: any) => m.id) })}>
                    Edit
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => setDeleting(t)} aria-label={`Delete ${t.name}`}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              )
            }
          >
            <div className="text-xs font-medium uppercase text-slate-400">Projects</div>
            <div className="mt-1 flex flex-wrap gap-1">{t.projects.length ? t.projects.map((p: any) => <Badge key={p.id} tone="violet">{p.key}</Badge>) : <span className="text-sm text-slate-500">None</span>}</div>
            <div className="mt-3 text-xs font-medium uppercase text-slate-400">Members</div>
            <div className="mt-1 text-sm text-slate-600 dark:text-slate-300">{t.members.map((m: any) => m.name).join(', ') || 'Nobody yet'}</div>
          </Card>
        ))}
      </div>
      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? 'Edit team' : 'New team'} footer={<Button onClick={() => save.mutate(editing)} loading={save.isPending} disabled={!editing?.name?.trim()}>Save</Button>}>
        {editing && (
          <div className="space-y-4">
            <Field label="Name">
              <input className="input" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </Field>
            <Field label="Description">
              <input className="input" value={editing.description} onChange={(e) => setEditing({ ...editing, description: e.target.value })} />
            </Field>
            <div>
              <span className="label">Members</span>
              <div className="scrollbar-thin max-h-56 space-y-1 overflow-y-auto rounded-lg border border-slate-200 p-2 dark:border-slate-700">
                {(members.data ?? []).map((m) => (
                  <label key={m.id} className="flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-slate-50 dark:hover:bg-slate-800">
                    <input type="checkbox" className="accent-brand-600" checked={editing.memberIds.includes(m.id)} onChange={(e) => setEditing({ ...editing, memberIds: e.target.checked ? [...editing.memberIds, m.id] : editing.memberIds.filter((x: string) => x !== m.id) })} />
                    {m.name} <span className="text-xs text-slate-400">{m.role_name}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>
        )}
      </Modal>
      <Confirm open={!!deleting} danger title={`Delete ${deleting?.name}?`} confirmLabel="Delete team" loading={del.isPending} onClose={() => setDeleting(null)} onConfirm={() => del.mutate(deleting.id)}>
        Its projects will have no owning team, which makes them visible to everyone in the organization.
      </Confirm>
    </div>
  );
}
