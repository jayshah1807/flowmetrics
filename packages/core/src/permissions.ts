// RBAC: one permission catalog shared by the API (enforcement) and the UI (show/hide).
// Built-in roles cover most teams; orgs can also create custom roles from these permissions.

export const PERMISSIONS = {
  'org:read': 'View organization settings',
  'org:update': 'Change organization settings',
  'org:delete': 'Delete the organization',
  'members:read': 'View members',
  'members:invite': 'Invite members',
  'members:update': 'Change member roles and status',
  'members:remove': 'Remove members',
  'roles:read': 'View roles',
  'roles:manage': 'Create, edit and delete custom roles',
  'teams:read': 'View teams',
  'teams:manage': 'Create and edit teams',
  'projects:read': 'View projects of my teams',
  'projects:read_all': 'View every project in the organization',
  'projects:manage': 'Change project settings and team ownership',
  'issues:read': 'View issues and ticket health',
  'metrics:read': 'View dashboards and metrics',
  'forecast:run': 'Run Monte Carlo forecasts',
  'exports:create': 'Export data to CSV',
  'integrations:read': 'View Jira connections and sync status',
  'integrations:manage': 'Connect, change and remove Jira connections',
  'sync:run': 'Start a sync manually',
  'alerts:read': 'View alert rules',
  'alerts:manage': 'Create and edit alert rules',
  'audit:read': 'View the audit log',
  'apikeys:manage': 'Create and revoke API keys',
  'views:share': 'Share saved views with the organization',
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export const PERMISSION_GROUPS: { name: string; permissions: Permission[] }[] = [
  { name: 'Organization', permissions: ['org:read', 'org:update', 'org:delete'] },
  { name: 'People', permissions: ['members:read', 'members:invite', 'members:update', 'members:remove', 'roles:read', 'roles:manage', 'teams:read', 'teams:manage'] },
  { name: 'Projects & data', permissions: ['projects:read', 'projects:read_all', 'projects:manage', 'issues:read', 'metrics:read', 'forecast:run', 'exports:create'] },
  { name: 'Integrations', permissions: ['integrations:read', 'integrations:manage', 'sync:run'] },
  { name: 'Alerts', permissions: ['alerts:read', 'alerts:manage'] },
  { name: 'Security', permissions: ['audit:read', 'apikeys:manage', 'views:share'] },
];

export type SystemRoleKey = 'owner' | 'admin' | 'manager' | 'member' | 'viewer';

const READ: Permission[] = ['org:read', 'members:read', 'roles:read', 'teams:read', 'projects:read', 'issues:read', 'metrics:read', 'alerts:read', 'integrations:read'];

export const SYSTEM_ROLES: Record<SystemRoleKey, { name: string; description: string; permissions: Permission[]; rank: number }> = {
  owner: { name: 'Owner', description: 'Full control, including deleting the organization.', permissions: ALL_PERMISSIONS, rank: 100 },
  admin: { name: 'Admin', description: 'Manages people, roles, integrations and security. Cannot delete the organization.', permissions: ALL_PERMISSIONS.filter((p) => p !== 'org:delete'), rank: 80 },
  manager: {
    name: 'Manager',
    description: 'Leads delivery: all projects, teams, alerts, forecasts and syncs.',
    permissions: [...READ, 'projects:read_all', 'projects:manage', 'teams:manage', 'forecast:run', 'exports:create', 'sync:run', 'alerts:manage', 'members:invite', 'views:share'],
    rank: 60,
  },
  member: { name: 'Member', description: "Sees their teams' projects, runs forecasts and exports.", permissions: [...READ, 'forecast:run', 'exports:create'], rank: 40 },
  viewer: { name: 'Viewer', description: "Read-only access to their teams' dashboards.", permissions: READ.filter((p) => p !== 'integrations:read'), rank: 20 },
};

export function hasPermission(granted: readonly string[], needed: Permission): boolean {
  return granted.includes(needed);
}

export function hasAll(granted: readonly string[], needed: readonly Permission[]): boolean {
  return needed.every((p) => granted.includes(p));
}

/** Privilege escalation guard: you can only grant permissions you hold yourself. */
export function canGrant(granterPermissions: readonly string[], rolePermissions: readonly string[]): boolean {
  return rolePermissions.every((p) => granterPermissions.includes(p));
}

export function isValidPermission(p: string): p is Permission {
  return p in PERMISSIONS;
}
