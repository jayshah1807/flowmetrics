import { useNavigate } from 'react-router-dom';
import { Logo } from '../components/brand';
import { useAuth } from '../lib/auth';
import { ConnectJira } from './settings/Integrations';

export function OnboardingPage() {
  const nav = useNavigate();
  const { org, me } = useAuth();
  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-brand-50 px-6 py-12 dark:from-slate-950 dark:via-slate-950 dark:to-slate-900">
      <div className="mx-auto max-w-5xl">
        <Logo />
        <h1 className="mt-10 text-3xl font-semibold">Welcome, {me?.user.name.split(' ')[0]}. Let's connect your Jira.</h1>
        <p className="mt-2 text-slate-500">
          {org?.name} is ready. Pick how to bring data in. You can add more connections later under <b>Jira connections</b>.
        </p>
        <div className="mt-8">
          <ConnectJira onDone={() => nav('/')} />
        </div>
        <button className="mt-8 text-sm text-slate-500 hover:underline" onClick={() => nav('/')}>
          Skip for now
        </button>
      </div>
    </div>
  );
}
