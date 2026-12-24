import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom';
import { BarChart3, Gauge, ShieldCheck, Sparkles } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Logo } from '../components/brand';
import { Button, Field, Spinner } from '../components/ui';

const DEMO = [
  { role: 'Owner', email: 'owner@flowmetric.dev', note: 'everything' },
  { role: 'Admin', email: 'admin@flowmetric.dev', note: 'people & security' },
  { role: 'Manager', email: 'manager@flowmetric.dev', note: 'all projects' },
  { role: 'Member', email: 'member@flowmetric.dev', note: 'Experience team only' },
  { role: 'Viewer', email: 'viewer@flowmetric.dev', note: 'read-only, Data team' },
];

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <div className="relative hidden overflow-hidden bg-slate-950 p-12 text-white lg:flex lg:flex-col">
        <div className="absolute -left-20 -top-20 h-96 w-96 rounded-full bg-brand-600/30 blur-3xl" />
        <div className="absolute -bottom-32 right-0 h-96 w-96 rounded-full bg-accent-500/20 blur-3xl" />
        <Logo className="relative [&_span]:text-white" />
        <div className="relative mt-auto max-w-md">
          <h1 className="text-4xl font-semibold leading-tight">See delivery risk before it becomes a missed date.</h1>
          <p className="mt-4 text-slate-300">Flowmetric turns your Jira history into health scores, flow metrics and Monte Carlo forecasts, for every team and the whole portfolio.</p>
          <ul className="mt-8 space-y-3 text-sm text-slate-300">
            {[
              [Gauge, 'Backlog, sprint and ticket health with explainable scores'],
              [BarChart3, 'Cycle time, cumulative flow, aging work and bottlenecks'],
              [Sparkles, 'Monte Carlo delivery forecasts with confidence levels'],
              [ShieldCheck, 'Custom roles, team scoping, audit log, SSO-ready auth'],
            ].map(([Icon, text]: any) => (
              <li key={text} className="flex items-center gap-3">
                <Icon className="h-4 w-4 text-accent-500" /> {text}
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="flex items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <Logo className="mb-8 lg:hidden" />
          {children}
        </div>
      </div>
    </div>
  );
}

export function LoginPage() {
  const { me, login } = useAuth();
  const nav = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (me) return <Navigate to="/" replace />;

  const submit = async (e?: FormEvent, creds?: { email: string; password: string }) => {
    e?.preventDefault();
    setBusy(true);
    setError('');
    try {
      await login(creds?.email ?? email, creds?.password ?? password);
      nav(new URLSearchParams(location.search).get('next') ?? '/');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell>
      <h2 className="text-2xl font-semibold">Sign in</h2>
      <p className="mt-1 text-sm text-slate-500">
        New here?{' '}
        <Link to="/register" className="font-medium text-brand-600 hover:underline">
          Create an account
        </Link>
      </p>
      <form onSubmit={submit} className="mt-6 space-y-4">
        <Field label="Email">
          <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </Field>
        <Field label="Password">
          <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        </Field>
        {error && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300" role="alert">{error}</p>}
        <Button className="w-full" loading={busy} type="submit">
          Sign in
        </Button>
      </form>
      <div className="mt-8">
        <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Explore the demo as…</div>
        <div className="grid grid-cols-2 gap-2">
          {DEMO.map((d) => (
            <button key={d.email} disabled={busy} onClick={() => submit(undefined, { email: d.email, password: 'Demo@12345' })} className="card px-3 py-2 text-left text-sm transition hover:border-brand-400">
              <div className="font-medium">{d.role}</div>
              <div className="text-xs text-slate-500">{d.note}</div>
            </button>
          ))}
        </div>
      </div>
    </Shell>
  );
}

export function RegisterPage() {
  const { me, register } = useAuth();
  const nav = useNavigate();
  const params = new URLSearchParams(location.search);
  const invite = params.get('invite');
  const [form, setForm] = useState({ name: '', email: params.get('email') ?? '', password: '', organizationName: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (me && !invite) return <Navigate to="/" replace />;
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await register({ name: form.name, email: form.email, password: form.password, ...(invite ? {} : { organizationName: form.organizationName }), ...(invite ? { inviteToken: invite } : {}) } as any);
      nav(invite ? `/invite/${invite}` : '/onboarding');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell>
      <h2 className="text-2xl font-semibold">{invite ? 'Create your account' : 'Start with Flowmetric'}</h2>
      <p className="mt-1 text-sm text-slate-500">
        Already have an account?{' '}
        <Link to="/login" className="font-medium text-brand-600 hover:underline">
          Sign in
        </Link>
      </p>
      <form onSubmit={submit} className="mt-6 space-y-4">
        <Field label="Your name">
          <input className="input" autoComplete="name" value={form.name} onChange={set('name')} required maxLength={100} />
        </Field>
        <Field label="Work email">
          <input className="input" type="email" autoComplete="email" value={form.email} onChange={set('email')} required readOnly={!!invite && !!params.get('email')} />
        </Field>
        <Field label="Password" hint="10+ characters with upper and lower case letters and a number.">
          <input className="input" type="password" autoComplete="new-password" value={form.password} onChange={set('password')} required minLength={10} />
        </Field>
        {!invite && (
          <Field label="Organization name">
            <input className="input" value={form.organizationName} onChange={set('organizationName')} required minLength={2} maxLength={80} placeholder="Acme Inc." />
          </Field>
        )}
        {error && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300" role="alert">{error}</p>}
        <Button className="w-full" loading={busy} type="submit">
          Create account
        </Button>
      </form>
    </Shell>
  );
}

export function AcceptInvitePage() {
  const { token } = useParams();
  const { me, reload, setOrgId } = useAuth();
  const nav = useNavigate();
  const [info, setInfo] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api(`/invitations/${token}`).then(setInfo).catch((e) => setError(e.message));
  }, [token]);

  const accept = async () => {
    setBusy(true);
    try {
      const r = await api(`/invitations/${token}/accept`, { method: 'POST' });
      await reload();
      setOrgId(r.orgId);
      nav('/');
    } catch (err) {
      setError((err as ApiError).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell>
      {!info && !error && <Spinner />}
      {error && <p className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">{error}</p>}
      {info && (
        <>
          <h2 className="text-2xl font-semibold">Join {info.orgName}</h2>
          <p className="mt-2 text-sm text-slate-500">
            {info.invitedBy ?? 'An admin'} invited <b>{info.email}</b> as <b>{info.roleName}</b>.
          </p>
          <div className="mt-6">
            {me ? (
              me.user.email.toLowerCase() === info.email.toLowerCase() ? (
                <Button className="w-full" loading={busy} onClick={accept}>
                  Accept invitation
                </Button>
              ) : (
                <p className="text-sm text-amber-700">You are signed in as {me.user.email}. Sign out and sign in as {info.email} to accept.</p>
              )
            ) : (
              <div className="space-y-2">
                <Link to={`/register?invite=${token}&email=${encodeURIComponent(info.email)}`}>
                  <Button className="w-full">Create an account</Button>
                </Link>
                <Link to={`/login?next=/invite/${token}`}>
                  <Button variant="secondary" className="w-full">
                    I already have an account
                  </Button>
                </Link>
              </div>
            )}
          </div>
        </>
      )}
    </Shell>
  );
}
