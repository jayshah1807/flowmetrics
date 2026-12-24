import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useOrgPath } from '../../lib/auth';
import { useInvalidateOrg, useOrgQuery } from '../../lib/hooks';
import { Button, Card, Field, useToast } from '../../components/ui';
import type { ProjectTabProps } from './ProjectPage';

export default function Settings({ projectId, project }: ProjectTabProps & { project: any }) {
  const path = useOrgPath();
  const toast = useToast();
  const invalidate = useInvalidateOrg();
  const { data: teams } = useOrgQuery<any[]>('/teams');
  const [teamId, setTeamId] = useState<string>(project.team?.id ?? '');
  const [s, setS] = useState({ ...project.settings, waitStatuses: project.settings.waitStatuses.join(', ') });

  const save = useMutation({
    mutationFn: () =>
      api(path(`/projects/${projectId}`), {
        method: 'PATCH',
        body: {
          teamId: teamId || null,
          settings: {
            waitStatuses: s.waitStatuses.split(',').map((x: string) => x.trim()).filter(Boolean),
            wipLimitPerPerson: Number(s.wipLimitPerPerson),
            healthyScore: Number(s.healthyScore),
            staleAfterDays: Number(s.staleAfterDays),
            maxStoryPoints: Number(s.maxStoryPoints),
          },
        },
      }),
    onSuccess: () => {
      toast('success', 'Project settings saved. Metrics were recalculated.');
      invalidate();
    },
    onError: (e) => toast('error', (e as Error).message),
  });

  const num = (k: string, label: string, hint: string, min: number, max: number) => (
    <Field label={label} hint={hint}>
      <input className="input" type="number" min={min} max={max} value={s[k]} onChange={(e) => setS({ ...s, [k]: e.target.value })} />
    </Field>
  );

  return (
    <div className="grid max-w-4xl gap-6">
      <Card title="Ownership" subtitle="People see a project if they belong to its team, or if their role can see all projects.">
        <Field label="Owning team">
          <select className="input" value={teamId} onChange={(e) => setTeamId(e.target.value)}>
            <option value="">No team (visible to everyone in the organization)</option>
            {teams?.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </Field>
      </Card>
      <Card title="How metrics are calculated">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <Field label="Waiting statuses" hint="Time spent in these statuses counts as waiting, not active work (flow efficiency, bottlenecks). Comma-separated.">
              <input className="input" value={s.waitStatuses} onChange={(e) => setS({ ...s, waitStatuses: e.target.value })} />
            </Field>
          </div>
          {num('wipLimitPerPerson', 'WIP limit per person', 'More items in progress than this flags overload', 1, 50)}
          {num('healthyScore', 'Healthy score threshold', 'Scores at or above this are "healthy"', 1, 100)}
          {num('staleAfterDays', 'Stale after (days)', 'Open issues not updated for this long are stale', 1, 365)}
          {num('maxStoryPoints', 'Max story points', 'Bigger stories are flagged as too big for one sprint', 1, 100)}
        </div>
      </Card>
      <div>
        <Button onClick={() => save.mutate()} loading={save.isPending}>
          Save changes
        </Button>
      </div>
    </div>
  );
}
