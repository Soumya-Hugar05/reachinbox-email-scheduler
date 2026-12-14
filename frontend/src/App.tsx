import { Loader2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ErrorState } from './components/ui/States';
import { useMe } from './hooks/queries';
import { DashboardLayout } from './layouts/DashboardLayout';
import { ComposePage } from './pages/ComposePage';
import { EmailListPage } from './pages/EmailListPage';
import { LoginPage } from './pages/LoginPage';
import { SettingsPage } from './pages/SettingsPage';
import { useSlackRedirectToast } from './hooks/useSlackRedirectToast';

function RequireAuth({ children }: { children: ReactNode }) {
  const { data: me, isLoading, error, refetch } = useMe();
  const location = useLocation();
  useSlackRedirectToast();
  if (isLoading) {
    return (
      <div className="flex h-full items-center justify-center text-ink-3" role="status">
        <Loader2 className="size-5 animate-spin" />
        <span className="sr-only">Loading</span>
      </div>
    );
  }
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => void refetch()} />;
  if (!me) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  return <>{children}</>;
}

function NotFound() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
      <p className="text-lg font-semibold">Page not found</p>
      <Link to="/scheduled" className="text-sm text-info hover:underline">
        Go to scheduled emails
      </Link>
    </div>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        element={
          <RequireAuth>
            <DashboardLayout />
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="/scheduled" replace />} />
        <Route path="/scheduled" element={<EmailListPage key="scheduled" view="scheduled" />} />
        <Route path="/sent" element={<EmailListPage key="sent" view="sent" />} />
        <Route path="/compose" element={<ComposePage />} />
        <Route path="/settings" element={<SettingsPage />} />
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  );
}
