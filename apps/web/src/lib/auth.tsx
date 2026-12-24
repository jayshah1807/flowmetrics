// Session + current organization + permissions, shared app-wide.
// UI permission checks are for showing/hiding things; the API enforces everything again.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Permission } from '@flowmetric/core';
import { api, onExpired, refreshSession, setAccessToken } from './api';

export interface OrgSummary {
  id: string;
  name: string;
  slug: string;
  role_key: string;
  role_name: string;
  permissions: string[];
  status: string;
}
interface Me {
  user: { id: string; email: string; name: string };
  organizations: OrgSummary[];
}

interface AuthState {
  ready: boolean;
  me: Me | null;
  org: OrgSummary | null;
  setOrgId: (id: string) => void;
  can: (p: Permission) => boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (input: { name: string; email: string; password: string; organizationName?: string }) => Promise<void>;
  logout: () => Promise<void>;
  reload: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);
const ORG_KEY = 'fm-org';

export function AuthProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [ready, setReady] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [orgId, setOrgIdState] = useState<string | null>(() => {
    try {
      return localStorage.getItem(ORG_KEY);
    } catch {
      return null;
    }
  });

  const accept = useCallback((data: any) => {
    setAccessToken(data.accessToken);
    setMe({ user: data.user, organizations: data.organizations });
  }, []);

  // On load: try to resume the session from the refresh cookie
  useEffect(() => {
    refreshSession()
      .then((d) => d && accept(d))
      .finally(() => setReady(true));
    onExpired(() => {
      setAccessToken(null);
      setMe(null);
      qc.clear();
    });
  }, [accept, qc]);

  // Silent refresh a little before the 15-minute access token expires
  useEffect(() => {
    if (!me) return;
    const t = setInterval(() => refreshSession().then((d) => d && accept(d)), 12 * 60_000);
    return () => clearInterval(t);
  }, [me, accept]);

  const activeOrgs = me?.organizations.filter((o) => o.status === 'active') ?? [];
  const org = activeOrgs.find((o) => o.id === orgId) ?? activeOrgs[0] ?? null;

  const setOrgId = useCallback(
    (id: string) => {
      setOrgIdState(id);
      try {
        localStorage.setItem(ORG_KEY, id);
      } catch {
        /* storage blocked */
      }
      qc.clear(); // never show one org's cached data in another
    },
    [qc],
  );

  const value = useMemo<AuthState>(
    () => ({
      ready,
      me,
      org,
      setOrgId,
      can: (p) => !!org?.permissions.includes(p),
      login: async (email, password) => accept(await api('/auth/login', { method: 'POST', body: { email, password } })),
      register: async (input) => accept(await api('/auth/register', { method: 'POST', body: input })),
      logout: async () => {
        await api('/auth/logout', { method: 'POST' }).catch(() => {});
        setAccessToken(null);
        setMe(null);
        qc.clear();
      },
      reload: async () => {
        const d = await api('/auth/me');
        setMe(d);
      },
    }),
    [ready, me, org, setOrgId, accept, qc],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const c = useContext(Ctx);
  if (!c) throw new Error('useAuth outside AuthProvider');
  return c;
}

/** Org-scoped API path helper: orgPath('/portfolio') → /orgs/<id>/portfolio */
export function useOrgPath() {
  const { org } = useAuth();
  return useCallback((p: string) => `/orgs/${org?.id}${p}`, [org?.id]);
}
