import { Clock, ExternalLink, LayoutList, LogOut, Menu, PenSquare, Search, Send, Settings, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Avatar } from '../components/ui/Avatar';
import { Button } from '../components/ui/Button';
import { useToast } from '../components/ui/toastContext';
import { useLogout, useMe, useStats } from '../hooks/queries';
import { oauthUrls } from '../services/endpoints';
import { cn } from '../utils/cn';

function NavItem({ to, icon, label, count, onNavigate }: { to: string; icon: ReactNode; label: string; count?: number; onNavigate?: () => void }) {
  return (
    <NavLink
      to={to}
      onClick={onNavigate}
      className={({ isActive }) =>
        cn(
          'flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors',
          isActive ? 'bg-subtle font-medium text-ink' : 'text-ink-2 hover:bg-subtle hover:text-ink',
        )
      }
    >
      {icon}
      <span className="flex-1">{label}</span>
      {typeof count === 'number' && <span className="text-xs text-ink-3 tabular-nums">{count.toLocaleString()}</span>}
    </NavLink>
  );
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const navigate = useNavigate();
  const { data: me } = useMe();
  const { data: stats } = useStats();
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 items-center gap-2 px-4">
        <span className="flex size-7 items-center justify-center rounded-md bg-ink text-xs font-bold text-white">RI</span>
        <span className="text-[15px] font-semibold tracking-tight">ReachInbox</span>
      </div>
      <div className="px-3 pb-3">
        <Button
          variant="primary"
          className="w-full"
          icon={<PenSquare className="size-4" />}
          onClick={() => {
            onNavigate?.();
            navigate('/compose');
          }}
        >
          Compose
        </Button>
      </div>
      <nav className="flex flex-col gap-0.5 px-3" aria-label="Main">
        <NavItem to="/scheduled" icon={<Clock className="size-4" />} label="Scheduled" count={stats?.scheduled} onNavigate={onNavigate} />
        <NavItem to="/sent" icon={<Send className="size-4" />} label="Sent" count={stats?.sent} onNavigate={onNavigate} />
        <NavItem to="/settings" icon={<Settings className="size-4" />} label="Senders & Slack" onNavigate={onNavigate} />
        {me?.user.isAdmin && (
          <a
            href={oauthUrls.queueDashboard}
            target="_blank"
            rel="noreferrer"
            className="flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm text-ink-2 hover:bg-subtle hover:text-ink"
          >
            <LayoutList className="size-4" />
            <span className="flex-1">Queue dashboard</span>
            <ExternalLink className="size-3.5 text-ink-3" />
          </a>
        )}
      </nav>
    </div>
  );
}

function UserMenu() {
  const { data: me } = useMe();
  const logout = useLogout();
  const navigate = useNavigate();
  const toast = useToast();
  if (!me) return null;
  return (
    <div className="flex items-center gap-3">
      <div className="hidden min-w-0 text-right sm:block">
        <p className="truncate text-sm font-medium leading-tight">{me.user.name}</p>
        <p className="truncate text-xs text-ink-3">{me.user.email}</p>
      </div>
      <Avatar name={me.user.name} src={me.user.avatarUrl} />
      <Button
        variant="ghost"
        size="sm"
        aria-label="Log out"
        title="Log out"
        loading={logout.isPending}
        icon={<LogOut className="size-4" />}
        onClick={() =>
          logout.mutate(undefined, {
            onSuccess: () => navigate('/login', { replace: true }),
            onError: () => toast.error('Could not log out', 'Please try again.'),
          })
        }
      />
    </div>
  );
}

/** Search box bound to ?q= so results are linkable and survive refresh. */
function SearchBox() {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const urlQ = params.get('q') ?? '';
  const [value, setValue] = useState(urlQ);
  const [syncedQ, setSyncedQ] = useState(urlQ);
  const enabled = location.pathname === '/scheduled' || location.pathname === '/sent';

  // Follow external URL changes (back/forward, links) without an effect.
  if (urlQ !== syncedQ) {
    setSyncedQ(urlQ);
    setValue(urlQ);
  }
  useEffect(() => {
    if (!enabled) return;
    const t = setTimeout(() => {
      const current = params.get('q') ?? '';
      if (value.trim() === current) return;
      const next = new URLSearchParams(params);
      if (value.trim()) next.set('q', value.trim());
      else next.delete('q');
      next.delete('page');
      setParams(next, { replace: true });
    }, 300);
    return () => clearTimeout(t);
  }, [value, enabled, params, setParams]);

  if (!enabled) return <div className="flex-1" />;
  return (
    <label className="relative flex max-w-md flex-1 items-center">
      <Search className="pointer-events-none absolute left-3 size-4 text-ink-3" aria-hidden />
      <span className="sr-only">Search emails</span>
      <input
        type="search"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Search recipient, subject or body"
        className="h-9 w-full rounded-md border border-line-strong bg-surface pr-3 pl-9 text-sm placeholder:text-ink-3 focus:border-accent focus:outline-none"
      />
    </label>
  );
}

export function DashboardLayout() {
  const [mobileOpen, setMobileOpen] = useState(false);
  return (
    <div className="flex h-full">
      <aside className="hidden w-60 shrink-0 border-r border-line bg-surface lg:block">
        <Sidebar />
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-ink/30" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-64 border-r border-line bg-surface">
            <button className="absolute top-4 right-3 text-ink-3" onClick={() => setMobileOpen(false)} aria-label="Close menu">
              <X className="size-5" />
            </button>
            <Sidebar onNavigate={() => setMobileOpen(false)} />
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-line bg-surface px-4">
          <button className="text-ink-2 lg:hidden" onClick={() => setMobileOpen(true)} aria-label="Open menu">
            <Menu className="size-5" />
          </button>
          <SearchBox />
          <div className="ml-auto">
            <UserMenu />
          </div>
        </header>
        <main className="min-h-0 flex-1 overflow-y-auto">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
