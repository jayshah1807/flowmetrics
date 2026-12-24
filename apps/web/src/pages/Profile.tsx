import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Laptop } from 'lucide-react';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { fmtDate } from '../lib/format';
import { Badge, Button, Card, Confirm, Field, Spinner, useToast } from '../components/ui';
import { PageHeader } from './settings/People';

function device(ua: string) {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge' : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows' : /Mac OS/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Linux/.test(ua) ? 'Linux' : '';
  return `${browser}${os ? ` on ${os}` : ''}`;
}

export function ProfilePage() {
  const { me, logout } = useAuth();
  const toast = useToast();
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => api<any[]>('/auth/sessions') });
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '', confirm: '' });
  const [allOpen, setAllOpen] = useState(false);

  const change = useMutation({
    mutationFn: () => api('/auth/password', { method: 'POST', body: { currentPassword: pw.currentPassword, newPassword: pw.newPassword } }),
    onSuccess: () => (toast('success', 'Password changed. Other devices were signed out.'), setPw({ currentPassword: '', newPassword: '', confirm: '' }), sessions.refetch()),
    onError: (e) => toast('error', (e as Error).message),
  });
  const logoutAll = useMutation({ mutationFn: () => api('/auth/logout-all', { method: 'POST' }), onSuccess: () => logout() });
  const mismatch = pw.confirm && pw.newPassword !== pw.confirm;

  return (
    <div className="max-w-3xl space-y-6">
      <PageHeader title="Your account" subtitle={`${me?.user.name} · ${me?.user.email}`} />
      <Card title="Organizations">
        <ul className="space-y-2 text-sm">
          {me?.organizations.map((o) => (
            <li key={o.id} className="flex items-center justify-between">
              {o.name} <Badge tone={o.role_key === 'owner' ? 'violet' : 'slate'}>{o.role_name}</Badge>
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Change password">
        <form className="grid gap-4 sm:grid-cols-3" onSubmit={(e) => (e.preventDefault(), change.mutate())}>
          <Field label="Current"><input className="input" type="password" autoComplete="current-password" required value={pw.currentPassword} onChange={(e) => setPw({ ...pw, currentPassword: e.target.value })} /></Field>
          <Field label="New" hint="10+ characters with a letter and a number"><input className="input" type="password" autoComplete="new-password" required minLength={10} value={pw.newPassword} onChange={(e) => setPw({ ...pw, newPassword: e.target.value })} /></Field>
          <Field label="Repeat new" error={mismatch ? "Doesn't match" : undefined}><input className="input" type="password" autoComplete="new-password" required value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} /></Field>
          <div className="sm:col-span-3"><Button type="submit" loading={change.isPending} disabled={!!mismatch}>Change password</Button></div>
        </form>
      </Card>
      <Card title="Where you're signed in" action={<Button size="sm" variant="danger" onClick={() => setAllOpen(true)}>Sign out everywhere</Button>}>
        {!sessions.data ? <Spinner /> : (
          <ul className="divide-y divide-slate-100 dark:divide-slate-800">
            {sessions.data.map((s) => (
              <li key={s.id} className="flex items-center gap-3 py-3 text-sm">
                <Laptop className="h-5 w-5 text-slate-400" />
                <div className="flex-1">
                  <div className="font-medium">{device(s.user_agent)} {s.current && <Badge tone="green">this device</Badge>}</div>
                  <div className="text-xs text-slate-500">{s.ip} · signed in {fmtDate(s.created_at, true)}</div>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Confirm open={allOpen} danger title="Sign out of every device?" confirmLabel="Sign out everywhere" loading={logoutAll.isPending} onClose={() => setAllOpen(false)} onConfirm={() => logoutAll.mutate()}>
        Use this if you lost a laptop or think someone else has access. You'll need to sign in again here too.
      </Confirm>
    </div>
  );
}
