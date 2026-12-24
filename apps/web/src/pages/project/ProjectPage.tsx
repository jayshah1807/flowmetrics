import { lazy, Suspense } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { ChevronLeft } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { useOrgQuery } from '../../lib/hooks';
import { timeAgo } from '../../lib/format';
import { Badge, ErrorState, Spinner, Tabs } from '../../components/ui';
import { IssueDrawer } from './IssueDrawer';

const Overview = lazy(() => import('./Overview'));
const Sprints = lazy(() => import('./Sprints'));
const Flow = lazy(() => import('./Flow'));
const Forecast = lazy(() => import('./Forecast'));
const Backlog = lazy(() => import('./Backlog'));
const Issues = lazy(() => import('./Issues'));
const Team = lazy(() => import('./Team'));
const Settings = lazy(() => import('./Settings'));

type Tab = 'overview' | 'sprints' | 'flow' | 'forecast' | 'backlog' | 'issues' | 'team' | 'settings';

export interface ProjectTabProps {
  projectId: string;
  openIssue: (key: string) => void;
  drill: (filters: Record<string, string>) => void; // jump to the Issues tab with filters
}

export function ProjectPage() {
  const { projectId = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const { can } = useAuth();
  const { data: project, error, refetch } = useOrgQuery<any>(`/projects/${projectId}`);
  const tab = (params.get('tab') as Tab) ?? 'overview';

  const setTab = (t: Tab, extra: Record<string, string> = {}) => {
    const p = new URLSearchParams();
    for (const k of ['days', 'from', 'to']) if (params.get(k)) p.set(k, params.get(k)!); // keep the date range
    p.set('tab', t);
    for (const [k, v] of Object.entries(extra)) p.set(k, v);
    setParams(p);
  };
  const openIssue = (key: string) => {
    const p = new URLSearchParams(params);
    p.set('issue', key);
    setParams(p);
  };
  const closeIssue = () => {
    const p = new URLSearchParams(params);
    p.delete('issue');
    setParams(p);
  };

  if (error) return <ErrorState error={error} onRetry={refetch} />;
  if (!project) return <Spinner />;

  const tabs: { id: Tab; label: string }[] = [
    { id: 'overview', label: 'Overview' },
    { id: 'sprints', label: 'Sprints' },
    { id: 'flow', label: 'Flow' },
    ...(can('forecast:run') ? [{ id: 'forecast' as Tab, label: 'Forecast' }] : []),
    { id: 'backlog', label: 'Backlog health' },
    ...(can('issues:read') ? [{ id: 'issues' as Tab, label: 'Issues' }] : []),
    { id: 'team', label: 'Team & quality' },
    ...(can('projects:manage') ? [{ id: 'settings' as Tab, label: 'Settings' }] : []),
  ];
  const props: ProjectTabProps = { projectId, openIssue, drill: (f) => setTab('issues', f) };

  return (
    <div className="space-y-5">
      <div>
        <Link to="/" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200">
          <ChevronLeft className="h-3 w-3" /> Portfolio
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">
            <span className="text-brand-600 dark:text-brand-400">{project.key}</span> {project.name}
          </h1>
          {project.team && <Badge tone="violet">{project.team.name}</Badge>}
          <span className="text-xs text-slate-500">synced {timeAgo(project.lastSyncedAt)}</span>
        </div>
      </div>
      <Tabs tabs={tabs} value={tab} onChange={(t) => setTab(t)} />
      <Suspense fallback={<Spinner />}>
        {tab === 'overview' && <Overview {...props} />}
        {tab === 'sprints' && <Sprints {...props} />}
        {tab === 'flow' && <Flow {...props} />}
        {tab === 'forecast' && <Forecast {...props} />}
        {tab === 'backlog' && <Backlog {...props} />}
        {tab === 'issues' && <Issues {...props} />}
        {tab === 'team' && <Team {...props} />}
        {tab === 'settings' && <Settings {...props} project={project} />}
      </Suspense>
      <IssueDrawer projectId={projectId} issueKey={params.get('issue')} onClose={closeIssue} />
    </div>
  );
}
