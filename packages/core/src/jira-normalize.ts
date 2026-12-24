// Turn raw Jira Cloud JSON into our clean `Issue` / `Sprint` shapes.
// Handles the messy parts: Jira's date format, ADF rich text, status categories,
// sprint history in the changelog, and epics via `parent` or the legacy Epic Link.
import type { Issue, Sprint, SprintChange, StatusCategory, Transition } from './types.js';

export interface FieldMap {
  storyPoints: string | null; // e.g. customfield_10016 (team-managed) or customfield_10036 "Story Points" (company-managed)
  /** Other story-point-like fields, tried in order when the main one is empty. Sites often have both. */
  storyPointsFallbacks?: string[];
  sprint: string | null; // e.g. customfield_10020
  flagged: string | null;
  epicLink: string | null; // legacy company-managed projects
}

/** "2026-12-01T10:15:30.000+0000" → "2026-12-01T10:15:30.000Z" (any offset) */
export function jiraToIso(value: string | null | undefined): string | null {
  if (!value) return null;
  const fixed = value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2');
  const t = Date.parse(fixed);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

/** Atlassian Document Format → plain text. Unknown nodes are walked for their text. */
export function adfToText(node: unknown): string {
  if (node == null) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(adfToText).join('');
  const n = node as { type?: string; text?: string; content?: unknown[]; attrs?: Record<string, unknown> };
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'hardBreak') return '\n';
  if (n.type === 'mention') return String(n.attrs?.text ?? '');
  if (n.type === 'taskItem') return `- [${n.attrs?.state === 'DONE' ? 'x' : ' '}] ${adfToText(n.content)}\n`;
  const inner = adfToText(n.content ?? []);
  const block = ['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote', 'rule'];
  return block.includes(n.type ?? '') ? `${inner}\n\n` : inner;
}

const CATEGORY_KEYS: Record<string, StatusCategory> = { new: 'todo', indeterminate: 'in_progress', done: 'done' };

export function guessCategory(statusName: string): StatusCategory {
  const s = statusName.toLowerCase();
  if (/(done|closed|resolved|released|complete|cancel|won't|wont)/.test(s)) return 'done';
  if (/(to ?do|open|backlog|new|selected|ready for dev|reopened)/.test(s)) return 'todo';
  return 'in_progress';
}

export function categoryFromJira(status: any, known?: Map<string, StatusCategory>): StatusCategory {
  const key = status?.statusCategory?.key;
  if (key && CATEGORY_KEYS[key]) return CATEGORY_KEYS[key];
  const name = status?.name ?? '';
  return known?.get(name.toLowerCase()) ?? guessCategory(name);
}

const parseIds = (v: string | null | undefined): number[] =>
  (v ?? '')
    .split(',')
    .map((x) => Number(x.trim()))
    .filter((x) => Number.isFinite(x) && x > 0);

export function normalizeIssue(raw: any, fields: FieldMap, statusCategories?: Map<string, StatusCategory>): Issue {
  const f = raw.fields ?? {};
  const histories: any[] = [...(raw.changelog?.histories ?? [])].sort((a, b) => Date.parse(jiraToIso(a.created) ?? '0') - Date.parse(jiraToIso(b.created) ?? '0'));

  // Learn categories from this issue's current status too
  const known = new Map(statusCategories ?? []);
  if (f.status?.name && f.status?.statusCategory?.key) known.set(f.status.name.toLowerCase(), CATEGORY_KEYS[f.status.statusCategory.key] ?? 'in_progress');
  const cat = (name: string | null) => (name ? known.get(name.toLowerCase()) ?? guessCategory(name) : null);

  const transitions: Transition[] = [];
  const sprintChanges: SprintChange[] = [];
  const seenSprints = new Set<number>();

  for (const h of histories) {
    const at = jiraToIso(h.created);
    if (!at) continue;
    for (const item of h.items ?? []) {
      const field = String(item.fieldId ?? item.field ?? '').toLowerCase();
      if (field === 'status') {
        transitions.push({ at, from: item.fromString ?? null, to: item.toString ?? '', fromCategory: cat(item.fromString ?? null), toCategory: cat(item.toString ?? '') ?? 'in_progress' });
      } else if (field === 'sprint' || (fields.sprint && field === fields.sprint.toLowerCase())) {
        const before = new Set(parseIds(item.from));
        const after = new Set(parseIds(item.to));
        for (const id of after) if (!before.has(id)) sprintChanges.push({ at, sprintId: id, change: 'added' });
        for (const id of before) if (!after.has(id)) sprintChanges.push({ at, sprintId: id, change: 'removed' });
        for (const id of [...before, ...after]) seenSprints.add(id);
      }
    }
  }

  const currentSprints: any[] = fields.sprint ? f[fields.sprint] ?? [] : [];
  for (const s of currentSprints) if (typeof s?.id === 'number') seenSprints.add(s.id);
  const open = currentSprints.find((s) => s.state === 'active') ?? currentSprints.find((s) => s.state === 'future');

  let epicKey: string | null = null;
  const parentType = f.parent?.fields?.issuetype;
  if (f.parent?.key && (parentType?.name === 'Epic' || parentType?.hierarchyLevel === 1)) epicKey = f.parent.key;
  else if (fields.epicLink && typeof f[fields.epicLink] === 'string') epicKey = f[fields.epicLink];

  const spFields = [fields.storyPoints, ...(fields.storyPointsFallbacks ?? [])].filter(Boolean) as string[];
  const sp = spFields.map((id) => f[id]).find((v) => typeof v === 'number' && Number.isFinite(v)) ?? null;
  const description = typeof f.description === 'string' ? f.description : adfToText(f.description).trim();
  const flaggedValue = fields.flagged ? f[fields.flagged] : null;

  return {
    id: String(raw.id),
    key: raw.key,
    projectKey: f.project?.key ?? String(raw.key).split('-')[0],
    summary: f.summary ?? '',
    description,
    type: f.issuetype?.name ?? 'Task',
    status: f.status?.name ?? 'Unknown',
    statusCategory: categoryFromJira(f.status, known),
    priority: f.priority?.name ?? 'Medium',
    assignee: f.assignee ? { id: f.assignee.accountId, name: f.assignee.displayName } : null,
    storyPoints: typeof sp === 'number' && Number.isFinite(sp) ? sp : null,
    epicKey,
    labels: Array.isArray(f.labels) ? f.labels : [],
    createdAt: jiraToIso(f.created) ?? new Date(0).toISOString(),
    updatedAt: jiraToIso(f.updated) ?? jiraToIso(f.created) ?? new Date(0).toISOString(),
    resolvedAt: jiraToIso(f.resolutiondate),
    dueDate: f.duedate ? new Date(f.duedate + 'T23:59:59Z').toISOString() : null,
    currentSprintId: open ? open.id : null,
    sprintIds: [...seenSprints],
    commentCount: f.comment?.total ?? 0,
    flagged: Array.isArray(flaggedValue) ? flaggedValue.length > 0 : !!flaggedValue,
    transitions,
    sprintChanges: sprintChanges.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
  };
}

export function normalizeSprint(raw: any): Sprint {
  return {
    id: Number(raw.id),
    name: raw.name ?? `Sprint ${raw.id}`,
    state: raw.state === 'active' || raw.state === 'future' ? raw.state : 'closed',
    startDate: jiraToIso(raw.startDate),
    endDate: jiraToIso(raw.endDate),
    completeDate: jiraToIso(raw.completeDate),
    goal: raw.goal ?? '',
  };
}

/** Find custom field ids by schema type first (reliable), then by name (fallback). */
export function detectFields(allFields: { id: string; name: string; schema?: { custom?: string } }[]): FieldMap {
  const bySchema = (needle: string) => allFields.find((x) => x.schema?.custom?.includes(needle))?.id ?? null;
  const byName = (...names: string[]) => allFields.find((x) => names.includes(x.name.toLowerCase()))?.id ?? null;
  // Team-managed projects estimate in "Story point estimate" (jsw-story-points); company-managed boards
  // usually in a plain number field called "Story Points". Many sites have both, so keep every candidate.
  const candidates = [bySchema('jsw-story-points'), byName('story points'), byName('story point estimate'), byName('story point')].filter((x, i, a): x is string => !!x && a.indexOf(x) === i);
  return {
    storyPoints: candidates[0] ?? null,
    storyPointsFallbacks: candidates.slice(1),
    sprint: bySchema('gh-sprint') ?? byName('sprint'),
    flagged: byName('flagged'),
    epicLink: bySchema('gh-epic-link') ?? byName('epic link'),
  };
}
