import { useOrgQuery } from '../../lib/hooks';
import { fmtDate } from '../../lib/format';
import { LevelBadge } from '../../components/brand';
import { Badge, Drawer, ErrorState, Spinner } from '../../components/ui';

const CAT_COLOR: Record<string, string> = { todo: 'bg-slate-400', in_progress: 'bg-sky-500', done: 'bg-emerald-500' };

export function IssueDrawer({ projectId, issueKey, onClose }: { projectId: string; issueKey: string | null; onClose: () => void }) {
  const { data, error, isLoading } = useOrgQuery<any>(issueKey ? `/projects/${projectId}/issues/${issueKey}` : null);
  const issue = data?.issue;
  return (
    <Drawer open={!!issueKey} onClose={onClose} title={issueKey ?? ''}>
      {isLoading && <Spinner />}
      {error && <ErrorState error={error} />}
      {issue && (
        <div className="space-y-6">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge>{issue.type}</Badge>
              <Badge tone={issue.statusCategory === 'done' ? 'green' : issue.statusCategory === 'in_progress' ? 'blue' : 'slate'}>{issue.status}</Badge>
              <Badge tone={issue.priority === 'Highest' || issue.priority === 'High' ? 'red' : 'slate'}>{issue.priority}</Badge>
              {issue.flagged && <Badge tone="amber">Flagged</Badge>}
            </div>
            <h2 className="mt-3 text-lg font-semibold">{issue.summary}</h2>
          </div>

          <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
            {[
              ['Assignee', issue.assignee?.name ?? 'Unassigned'],
              ['Story points', issue.storyPoints ?? '–'],
              ['Epic', issue.epicKey ?? '–'],
              ['Labels', issue.labels.join(', ') || '–'],
              ['Created', fmtDate(issue.createdAt)],
              ['Updated', fmtDate(issue.updatedAt)],
              ['Resolved', fmtDate(issue.resolvedAt)],
              ['Due', fmtDate(issue.dueDate)],
            ].map(([k, v]) => (
              <div key={k as string}>
                <dt className="text-xs text-slate-500">{k}</dt>
                <dd className="font-medium">{v}</dd>
              </div>
            ))}
          </dl>

          <section>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold">Ticket health</h3>
              <LevelBadge score={data.health.score} />
            </div>
            {data.health.problems.length === 0 ? (
              <p className="text-sm text-emerald-600">Ready to work on. No problems found.</p>
            ) : (
              <ul className="space-y-2">
                {data.health.problems.map((p: any) => (
                  <li key={p.id} className="rounded-lg border border-slate-200 p-2.5 text-sm dark:border-slate-700">
                    <div className="flex items-center gap-2 font-medium">
                      <Badge tone={p.severity === 'high' ? 'red' : p.severity === 'medium' ? 'amber' : 'slate'}>{p.severity}</Badge> {p.label}
                    </div>
                    <p className="mt-1 text-slate-500">{p.hint}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h3 className="mb-2 text-sm font-semibold">Description</h3>
            <p className="whitespace-pre-wrap rounded-lg bg-slate-50 p-3 text-sm text-slate-700 dark:bg-slate-800/50 dark:text-slate-300">{issue.description || <i className="text-slate-400">No description</i>}</p>
          </section>

          <section>
            <h3 className="mb-3 text-sm font-semibold">Status history</h3>
            {!issue.transitions.length && <p className="text-sm text-slate-500">No status changes yet.</p>}
            <ol className="relative space-y-3 border-l border-slate-200 pl-5 dark:border-slate-700">
              {issue.transitions.map((t: any, i: number) => (
                <li key={i} className="text-sm">
                  <span className={`absolute -left-[5px] mt-1.5 h-2.5 w-2.5 rounded-full ${CAT_COLOR[t.toCategory]}`} />
                  <div>
                    <span className="text-slate-500">{t.from ?? 'Created'}</span> → <b>{t.to}</b>
                  </div>
                  <div className="text-xs text-slate-400">{fmtDate(t.at, true)}</div>
                </li>
              ))}
            </ol>
          </section>

          {issue.sprintChanges.length > 0 && (
            <section>
              <h3 className="mb-2 text-sm font-semibold">Sprint changes</h3>
              <ul className="space-y-1 text-sm">
                {issue.sprintChanges.map((c: any, i: number) => (
                  <li key={i} className="flex justify-between">
                    <span>
                      {c.change === 'added' ? 'Added to' : 'Removed from'} sprint {c.sprintId}
                    </span>
                    <span className="text-xs text-slate-400">{fmtDate(c.at, true)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </Drawer>
  );
}
