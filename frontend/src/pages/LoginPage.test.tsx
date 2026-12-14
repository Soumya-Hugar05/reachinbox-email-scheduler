import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockApi, renderWithProviders, testConfig, testUser } from '../test/utils';
import { LoginPage } from './LoginPage';

// Component tests against a MOCKED API (see test/utils.tsx).
const signedOut = () => ({ status: 401, body: { error: { code: 'UNAUTHENTICATED', message: 'Sign in' } } });

describe('LoginPage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('links to the server-side Google OAuth start', async () => {
    mockApi({ 'GET /api/auth/me': signedOut, 'GET /api/config': () => ({ body: { data: testConfig } }) });
    renderWithProviders(<LoginPage />, { route: '/login' });
    expect(await screen.findByRole('link', { name: /Continue with Google/ })).toHaveAttribute('href', '/api/auth/google');
  });

  it('explains OAuth errors from the callback', async () => {
    mockApi({ 'GET /api/auth/me': signedOut, 'GET /api/config': () => ({ body: { data: testConfig } }) });
    renderWithProviders(<LoginPage />, { route: '/login?error=access_denied' });
    expect(await screen.findByText('Google sign-in was cancelled.')).toBeInTheDocument();
  });

  it('warns when Google OAuth is not configured', async () => {
    mockApi({ 'GET /api/auth/me': signedOut, 'GET /api/config': () => ({ body: { data: { ...testConfig, googleConfigured: false } } }) });
    renderWithProviders(<LoginPage />, { route: '/login' });
    expect(await screen.findByText(/not configured on the server/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Continue with Google/ })).toHaveAttribute('aria-disabled', 'true');
  });

  it('redirects a signed-in user to the dashboard', async () => {
    mockApi({ 'GET /api/auth/me': () => ({ body: { data: { user: testUser, csrfToken: 't' } } }), 'GET /api/config': () => ({ body: { data: testConfig } }) });
    renderWithProviders(<LoginPage />, { route: '/login' });
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/scheduled'));
  });
});
