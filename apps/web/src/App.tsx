import { lazy, Suspense, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import type { Permission } from '@flowmetric/core';
import { useAuth } from './lib/auth';
import { Layout } from './components/Layout';
import { Empty, Spinner } from './components/ui';
import { LogoMark } from './components/brand';
import { AcceptInvitePage, LoginPage, RegisterPage } from './pages/Auth';

// Route-level code splitting: the login page doesn't download chart code
const PortfolioPage = lazy(() => import('./pages/Portfolio').then((m) => ({ default: m.PortfolioPage })));
const ProjectPage = lazy(() => import('./pages/project/ProjectPage').then((m) => ({ default: m.ProjectPage })));
const OnboardingPage = lazy(() => import('./pages/Onboarding').then((m) => ({ default: m.OnboardingPage })));
const AlertsPage = lazy(() => import('./pages/Alerts').then((m) => ({ default: m.AlertsPage })));
const ProfilePage = lazy(() => import('./pages/Profile').then((m) => ({ default: m.ProfilePage })));
const MembersPage = lazy(() => import('./pages/settings/People').then((m) => ({ default: m.MembersPage })));
const TeamsPage = lazy(() => import('./pages/settings/People').then((m) => ({ default: m.TeamsPage })));
const RolesPage = lazy(() => import('./pages/settings/Roles').then((m) => ({ default: m.RolesPage })));
const IntegrationsPage = lazy(() => import('./pages/settings/Integrations').then((m) => ({ default: m.IntegrationsPage })));
const ApiKeysPage = lazy(() => import('./pages/settings/Admin').then((m) => ({ default: m.ApiKeysPage })));
const AuditPage = lazy(() => import('./pages/settings/Admin').then((m) => ({ default: m.AuditPage })));
const OrganizationPage = lazy(() => import('./pages/settings/Admin').then((m) => ({ default: m.OrganizationPage })));

function Splash() {
  return (
    <div className="grid min-h-screen place-items-center">
      <LogoMark className="h-12 w-12 animate-pulse" />
    </div>
  );
}

/** Signed in + has an organization. Otherwise sends you to the right place. */
function RequireAuth({ children }: { children: ReactNode }) {
  const { ready, me, org } = useAuth();
  const loc = useLocation();
  if (!ready) return <Splash />;
  if (!me) return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  if (!org)
    return (
      <div className="grid min-h-screen place-items-center p-6">
        <Empty title="No active organization">Your access was removed or suspended. Ask an admin to invite you again, or create a new organization by registering.</Empty>
      </div>
    );
  return <>{children}</>;
}

/** Hides pages you don't have permission for. The API checks again, this is only UX. */
function Gate({ perm, children }: { perm: Permission; children: ReactNode }) {
  const { can } = useAuth();
  if (!can(perm)) return <Empty title="You don't have access to this page">Ask an admin of your organization for the permission “{perm}”.</Empty>;
  return <>{children}</>;
}

export function App() {
  return (
    <Suspense fallback={<Splash />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/register" element={<RegisterPage />} />
        <Route path="/invite/:token" element={<AcceptInvitePage />} />
        <Route path="/onboarding" element={<RequireAuth><OnboardingPage /></RequireAuth>} />
        <Route element={<RequireAuth><Suspense fallback={<Spinner />}><Layout /></Suspense></RequireAuth>}>
          <Route index element={<Gate perm="metrics:read"><PortfolioPage /></Gate>} />
          <Route path="projects/:projectId" element={<Gate perm="projects:read"><ProjectPage /></Gate>} />
          <Route path="alerts" element={<Gate perm="alerts:read"><AlertsPage /></Gate>} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="settings">
            <Route index element={<Navigate to="members" replace />} />
            <Route path="members" element={<Gate perm="members:read"><MembersPage /></Gate>} />
            <Route path="teams" element={<Gate perm="teams:read"><TeamsPage /></Gate>} />
            <Route path="roles" element={<Gate perm="roles:read"><RolesPage /></Gate>} />
            <Route path="integrations" element={<Gate perm="integrations:read"><IntegrationsPage /></Gate>} />
            <Route path="api-keys" element={<Gate perm="apikeys:manage"><ApiKeysPage /></Gate>} />
            <Route path="audit" element={<Gate perm="audit:read"><AuditPage /></Gate>} />
            <Route path="organization" element={<Gate perm="org:read"><OrganizationPage /></Gate>} />
          </Route>
          <Route path="*" element={<Empty title="Page not found">Check the address, or use Ctrl K to search.</Empty>} />
        </Route>
      </Routes>
    </Suspense>
  );
}
