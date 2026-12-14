import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end UI tests. By default every /api request is intercepted in the
 * browser with a MOCKED backend (see e2e/mockApi.ts), so these tests exercise
 * the real built UI, routing and browser behaviour without needing Google
 * OAuth. The live stack is covered by the backend integration/load tests.
 */
const PORT = 5174;

export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: true,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile-chromium', use: { ...devices['Pixel 7'] } },
  ],
  webServer: {
    // The production build, served by `vite preview`.
    command: `npm run build && npx vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
