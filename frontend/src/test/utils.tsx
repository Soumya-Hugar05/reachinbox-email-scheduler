import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { vi } from 'vitest';
import { ToastProvider } from '../components/ui/Toast';

/**
 * Test double for the backend: routes fetch calls by method + path. This is a
 * MOCKED API used only by frontend component tests; the real API is covered by
 * the backend integration tests.
 */
export type Handler = (req: { url: URL; init: RequestInit; body: unknown }) => { status?: number; body?: unknown } | undefined;

export function mockApi(routes: Record<string, Handler>) {
  const calls: Array<{ method: string; path: string; headers: Record<string, string>; body: unknown }> = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input), 'http://localhost');
    const method = (init.method ?? 'GET').toUpperCase();
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ method, path: url.pathname, headers: (init.headers ?? {}) as Record<string, string>, body });
    const handler = routes[`${method} ${url.pathname}`];
    const res = handler?.({ url, init, body }) ?? { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Not found' } } };
    const status = res.status ?? 200;
    return new Response(status === 204 ? null : JSON.stringify(res.body ?? {}), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, calls };
}

export const testUser = { id: 'u1', name: 'Ada Lovelace', email: 'ada@example.com', avatarUrl: null, isAdmin: false };
export const testConfig = {
  googleConfigured: true,
  slackConfigured: true,
  defaultSenderAvailable: false,
  limits: { minSendDelayMs: 2000, maxEmailsPerHourPerSender: 200, maxRecipientsPerCampaign: 10_000, rateLimitWindowMs: 3_600_000 },
};

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location">{loc.pathname + loc.search}</div>;
}

export function renderWithProviders(ui: ReactElement, { route = '/', path = '*' }: { route?: string; path?: string } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } });
  return {
    client,
    ...render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[route]}>
          <ToastProvider>
            <Routes>
              <Route path={path} element={ui} />
              <Route path="*" element={null} />
            </Routes>
            <LocationProbe />
          </ToastProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  };
}
