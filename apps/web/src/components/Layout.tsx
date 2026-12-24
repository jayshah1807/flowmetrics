import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Command } from 'cmdk';
import { Bell, Building2, CalendarRange, ChevronDown, KeyRound, LayoutDashboard, LogOut, Menu, Moon, Plug, ScrollText, Search, Settings, Shield, Siren, Sun, User, Users, UsersRound } from 'lucide-react';
import type { Permission } from '@flowmetric/core';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useInvalidateOrg, useLiveEvents, useOrgQuery, useRange } from '../lib/hooks';
import { SEVERITY_STYLE, timeAgo } from '../lib/format';
import { Logo } from './brand';
import { cx, useToast } from './ui';

const NAV: { to: string; label: string; icon: any; perm?: Permission; section?: string }[] = [
  { to: '/', label: 'Portfolio', icon: LayoutDashboard, perm: 'metrics:read' },
  { to: '/alerts', label: 'Alerts', icon: Siren, perm: 'alerts:read' },
  { to: '/settings/members', label: 'Members', icon: Users, perm: 'members:read', section: 'Admin' },
  { to: '/settings/teams', label: 'Teams', icon: UsersRound, perm: 'teams:read', section: 'Admin' },
  { to: '/settings/roles', label: 'Roles & permissions', icon: Shield, perm: 'roles:read', section: 'Admin' },
  { to: '/settings/integrations', label: 'Jira connections', icon: Plug, perm: 'integrations:read', section: 'Admin' },
  { to: '/settings/api-keys', label: 'API keys', icon: KeyRound, perm: 'apikeys:manage', section: 'Admin' },
  { to: '/settings/audit', label: 'Audit log', icon: ScrollText, perm: 'audit:read', section: 'Admin' },
  { to: '/settings/organization', label: 'Organization', icon: Building2, perm: 'org:read', section: 'Admin' },
];

export function useTheme() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  const toggle = () => {
    const next = !dark;
    document.documentElement.classList.toggle('dark', next);
    try {
      localStorage.setItem('fm-theme', next ? 'dark' : 'light');
    } catch {
      /* ignore */
    }
    setDark(next);
  };
  return { dark, toggle };
}

function RangePicker() {
  const r = useRange();
  const [custom, setCustom] = useState(false);
  return (
    <div className="flex items-center gap-1.5">
      <CalendarRange className="h-4 w-4 text-slate-400" />
      <select aria-label="Date range" className="input w-auto py-1.5" value={custom || !r.days ? 'custom' : String(r.days)} onChange={(e) => (e.target.value === 'custom' ? setCustom(true) : (setCustom(false), r.set({ days: Number(e.target.value) })))}>
        {[14, 30, 90, 180, 365].map((d) => (
          <option key={d} value={d}>
            Last {d} days
          </option>
        ))}
        <option value="custom">Custom…</option>
      </select>
      {(custom || !r.days) && (
        <>
          <input type="date" className="input w-auto py-1.5" value={r.from} max={r.to} onChange={(e) => e.target.value && r.set({ from: e.target.value, to: r.to })} aria-label="From" />
          <input type="date" className="input w-auto py-1.5" value={r.to} min={r.from} onChange={(e) => e.target.value && r.set({ from: r.from, to: e.target.value })} aria-label="To" />
        </>
      )}
    </div>
  );
}

function Notifications() {
  const [open, setOpen] = useState(false);
  const { data, refetch } = useOrgQuery<{ items: any[]; unread: number }>('/notifications', { refetchInterval: 60_000 });
  const { org } = useAuth();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);
  const markAll = async () => {
    await api(`/orgs/${org!.id}/notifications/read`, { method: 'POST', body: {} });
    refetch();
  };
  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen(!open)} className="relative rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label={`Notifications${data?.unread ? `, ${data.unread} unread` : ''}`}>
        <Bell className="h-5 w-5" />
        {!!data?.unread && <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold text-white">{data.unread > 9 ? '9+' : data.unread}</span>}
      </button>
      {open && (
        <div className="card absolute right-0 z-30 mt-2 w-96 overflow-hidden shadow-xl">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5 dark:border-slate-800">
            <span className="text-sm font-semibold">Notifications</span>
            {!!data?.unread && (
              <button onClick={markAll} className="text-xs text-brand-600 hover:underline">
                Mark all read
              </button>
            )}
          </div>
          <div className="scrollbar-thin max-h-96 overflow-y-auto">
            {!data?.items.length && <p className="p-6 text-center text-sm text-slate-500">You're all caught up.</p>}
            {data?.items.map((n) => (
              <Link key={n.id} to={n.link ?? '/'} onClick={() => setOpen(false)} className={cx('block border-b border-slate-100 px-4 py-3 text-sm hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50', !n.read_at && 'bg-brand-50/40 dark:bg-brand-500/5')}>
                <div className="flex items-center gap-2">
                  <span className={cx('rounded border px-1.5 text-[10px] font-semibold uppercase', SEVERITY_STYLE[n.severity as keyof typeof SEVERITY_STYLE] ?? SEVERITY_STYLE.info)}>{n.severity}</span>
                  <span className="font-medium">{n.title}</span>
                </div>
                <p className="mt-1 text-slate-600 dark:text-slate-400">{n.body}</p>
                <p className="mt-1 text-xs text-slate-400">{timeAgo(n.created_at)}</p>
              </Link>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function CommandPalette({ open, setOpen }: { open: boolean; setOpen: (o: boolean) => void }) {
  const nav = useNavigate();
  const { can, logout } = useAuth();
  const theme = useTheme();
  const { data: projects } = useOrgQuery<any[]>(open ? '/projects' : null);
  const go = (to: string) => {
    setOpen(false);
    nav(to);
  };
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-slate-900/50 p-4 pt-[15vh] backdrop-blur-sm" onMouseDown={() => setOpen(false)}>
      <Command label="Command palette" className="card w-full max-w-xl overflow-hidden shadow-2xl" onMouseDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
        <div className="flex items-center gap-2 border-b border-slate-100 px-4 dark:border-slate-800">
          <Search className="h-4 w-4 text-slate-400" />
          <Command.Input autoFocus placeholder="Jump to a project, page or action…" className="w-full bg-transparent py-3.5 text-sm outline-none" />
        </div>
        <Command.List className="scrollbar-thin max-h-80 overflow-y-auto p-2 text-sm">
          <Command.Empty className="p-4 text-center text-slate-500">No results.</Command.Empty>
          <Command.Group heading="Projects" className="text-xs text-slate-400 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
            {projects?.map((p) => (
              <Command.Item key={p.id} value={`${p.key} ${p.name}`} onSelect={() => go(`/projects/${p.id}`)} className="flex cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-sm text-slate-700 dark:text-slate-200">
                <span>
                  <b>{p.key}</b> {p.name}
                </span>
                <span className="text-xs text-slate-400">health {p.health}</span>
              </Command.Item>
            ))}
          </Command.Group>
          <Command.Group heading="Pages" className="text-xs text-slate-400 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
            {NAV.filter((n) => !n.perm || can(n.perm)).map((n) => (
              <Command.Item key={n.to} value={n.label} onSelect={() => go(n.to)} className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-700 dark:text-slate-200">
                <n.icon className="h-4 w-4" /> {n.label}
              </Command.Item>
            ))}
            <Command.Item value="Profile and security" onSelect={() => go('/profile')} className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-700 dark:text-slate-200">
              <User className="h-4 w-4" /> Profile & sessions
            </Command.Item>
          </Command.Group>
          <Command.Group heading="Actions" className="text-xs text-slate-400 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5">
            <Command.Item value="Toggle dark mode theme" onSelect={() => (theme.toggle(), setOpen(false))} className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-700 dark:text-slate-200">
              {theme.dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />} Toggle dark mode
            </Command.Item>
            <Command.Item value="Sign out log out" onSelect={() => logout()} className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-700 dark:text-slate-200">
              <LogOut className="h-4 w-4" /> Sign out
            </Command.Item>
          </Command.Group>
        </Command.List>
      </Command>
    </div>
  );
}

export function Layout() {
  const { me, org, setOrgId, can, logout } = useAuth();
  const theme = useTheme();
  const toast = useToast();
  const invalidate = useInvalidateOrg();
  const [palette, setPalette] = useState(false);
  const [mobileNav, setMobileNav] = useState(false);
  const [userMenu, setUserMenu] = useState(false);
  const loc = useLocation();
  const nav = useNavigate();
  useEffect(() => setMobileNav(false), [loc.pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useLiveEvents((type, data) => {
    if (type === 'sync.finished') {
      toast('success', `Jira sync finished: ${data.issues} issues updated`);
      invalidate();
    } else if (type === 'sync.failed') toast('error', `Jira sync failed: ${data.error}`);
    else if (type === 'notification') {
      toast(data.severity === 'critical' ? 'error' : 'info', data.title);
      invalidate('/notifications');
    } else if (type === 'data.updated') invalidate();
  });

  const items = NAV.filter((n) => !n.perm || can(n.perm));
  const orgs = me?.organizations.filter((o) => o.status === 'active') ?? [];
  const sidebar = (
    <nav className="flex h-full flex-col gap-1 p-3" aria-label="Main">
      <Link to="/" className="mb-4 px-2 pt-1">
        <Logo />
      </Link>
      {items.map((n, i) => (
        <div key={n.to}>
          {n.section && items[i - 1]?.section !== n.section && <div className="mb-1 mt-5 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">{n.section}</div>}
          <NavLink to={n.to} end={n.to === '/'} className={({ isActive }) => cx('flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition', isActive ? 'bg-brand-50 text-brand-700 dark:bg-brand-500/10 dark:text-brand-400' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800')}>
            <n.icon className="h-4 w-4" />
            {n.label}
          </NavLink>
        </div>
      ))}
      <div className="mt-auto rounded-xl bg-gradient-to-br from-brand-500/10 to-accent-500/10 p-3 text-xs text-slate-600 dark:text-slate-400">
        Press <span className="kbd">Ctrl</span> <span className="kbd">K</span> to jump anywhere.
      </div>
    </nav>
  );

  return (
    <div className="flex min-h-screen">
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2">
        Skip to content
      </a>
      <aside className="sticky top-0 hidden h-screen w-64 shrink-0 border-r border-slate-200 bg-white lg:block dark:border-slate-800 dark:bg-slate-900">{sidebar}</aside>
      {mobileNav && (
        <div className="fixed inset-0 z-40 lg:hidden" onClick={() => setMobileNav(false)}>
          <div className="absolute inset-0 bg-slate-900/50" />
          <aside className="absolute left-0 top-0 h-full w-64 bg-white dark:bg-slate-900" onClick={(e) => e.stopPropagation()}>
            {sidebar}
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 flex flex-wrap items-center gap-3 border-b border-slate-200 bg-white/80 px-4 py-2.5 backdrop-blur lg:px-6 dark:border-slate-800 dark:bg-slate-950/80">
          <button className="rounded p-1.5 lg:hidden" onClick={() => setMobileNav(true)} aria-label="Open menu">
            <Menu className="h-5 w-5" />
          </button>
          {orgs.length > 1 ? (
            <select aria-label="Organization" className="input w-auto py-1.5 font-medium" value={org?.id} onChange={(e) => (setOrgId(e.target.value), nav('/'))}>
              {orgs.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-sm font-semibold">{org?.name}</span>
          )}
          <span className="hidden text-xs text-slate-400 sm:inline">{org?.role_name}</span>
          <button onClick={() => setPalette(true)} className="ml-2 hidden items-center gap-2 rounded-lg border border-slate-200 px-3 py-1.5 text-sm text-slate-400 hover:border-slate-300 md:flex dark:border-slate-700">
            <Search className="h-4 w-4" /> Search… <span className="kbd">Ctrl K</span>
          </button>
          <div className="ml-auto flex items-center gap-1">
            <RangePicker />
            <button onClick={theme.toggle} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Toggle dark mode">
              {theme.dark ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
            </button>
            <Notifications />
            <div className="relative">
              <button onClick={() => setUserMenu(!userMenu)} onBlur={() => setTimeout(() => setUserMenu(false), 150)} className="flex items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-slate-100 dark:hover:bg-slate-800" aria-label="Account menu">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-gradient-to-br from-brand-500 to-accent-500 text-xs font-bold text-white">{me?.user.name.split(' ').map((s) => s[0]).join('').slice(0, 2)}</span>
                <ChevronDown className="h-4 w-4 text-slate-400" />
              </button>
              {userMenu && (
                <div className="card absolute right-0 z-30 mt-2 w-60 p-1.5 shadow-xl">
                  <div className="px-3 py-2">
                    <div className="text-sm font-medium">{me?.user.name}</div>
                    <div className="text-xs text-slate-500">{me?.user.email}</div>
                  </div>
                  <Link to="/profile" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-slate-100 dark:hover:bg-slate-800">
                    <Settings className="h-4 w-4" /> Profile & security
                  </Link>
                  <button onClick={() => logout()} className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-500/10">
                    <LogOut className="h-4 w-4" /> Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>
        <main id="main" className="mx-auto w-full max-w-[1500px] flex-1 p-4 lg:p-6">
          <Outlet />
        </main>
      </div>
      <CommandPalette open={palette} setOpen={setPalette} />
    </div>
  );
}
