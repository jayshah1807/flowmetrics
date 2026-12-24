// Normalized data model. Jira's raw JSON is converted into these shapes once
// (apps/api/src/jira/normalize.ts), so every metric works on clean, typed data.

export type StatusCategory = 'todo' | 'in_progress' | 'done';

export interface Person {
  id: string;
  name: string;
}

export interface Transition {
  at: string; // ISO timestamp
  from: string | null;
  to: string;
  fromCategory: StatusCategory | null;
  toCategory: StatusCategory;
}

export interface SprintChange {
  at: string;
  sprintId: number;
  change: 'added' | 'removed';
}

export interface Issue {
  id: string;
  key: string;
  projectKey: string;
  summary: string;
  description: string;
  type: string; // Story | Bug | Task | Epic | Sub-task | custom
  status: string;
  statusCategory: StatusCategory;
  priority: string;
  assignee: Person | null;
  storyPoints: number | null;
  epicKey: string | null;
  labels: string[];
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  dueDate: string | null;
  currentSprintId: number | null;
  sprintIds: number[];
  commentCount: number;
  flagged: boolean;
  transitions: Transition[]; // oldest first
  sprintChanges: SprintChange[]; // oldest first
}

export interface Sprint {
  id: number;
  name: string;
  state: 'closed' | 'active' | 'future';
  startDate: string | null;
  endDate: string | null;
  completeDate: string | null;
  goal: string;
}

export interface ProjectSettings {
  /** Statuses where work is waiting, not being worked on (for flow efficiency) */
  waitStatuses: string[];
  /** Max items in progress per person before we flag overload */
  wipLimitPerPerson: number;
  /** Score at or above this is "healthy" */
  healthyScore: number;
  /** Days without updates before an open issue is "stale" */
  staleAfterDays: number;
  /** Story points above this are "too big to finish in a sprint" */
  maxStoryPoints: number;
}

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  waitStatuses: ['Blocked', 'In Review', 'Waiting', 'On Hold', 'Ready for QA'],
  wipLimitPerPerson: 3,
  healthyScore: 80,
  staleAfterDays: 30,
  maxStoryPoints: 13,
};

export interface DateRange {
  from: string; // ISO date
  to: string;
}
