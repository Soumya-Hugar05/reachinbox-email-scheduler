import { expect, test } from '@playwright/test';
import { installMockApi } from './mockApi';

// UI end-to-end tests against a MOCKED API (e2e/mockApi.ts).

test('signed-out users are sent to the login page', async ({ page }) => {
  await installMockApi(page, { signedIn: false });
  await page.goto('/scheduled');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('link', { name: 'Continue with Google' })).toHaveAttribute('href', '/api/auth/google');
});

test('compose → schedule → appears in Scheduled, then search', async ({ page }) => {
  const state = await installMockApi(page);
  await page.goto('/');
  await expect(page).toHaveURL(/\/scheduled$/);
  await expect(page.getByText('No scheduled emails')).toBeVisible();

  await page.goto('/compose');
  await expect(page.getByRole('heading', { name: 'Compose new email' })).toBeVisible();
  await page.getByTestId('recipient-file').setInputFiles({
    name: 'leads.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('name,email\nAnn,ann@example.com\nBob,bob@example.org\nBad,not-an-email\n'),
  });
  await expect(page.getByTestId('recipient-counts')).toContainText('Valid2');
  await page.getByLabel('Subject').fill('Launch news');
  await page.getByLabel('Body').fill('Hello from the e2e test');
  await page.getByRole('button', { name: 'In 1 hour' }).click();
  await page.getByRole('button', { name: 'Schedule', exact: true }).click();

  await expect(page).toHaveURL(/\/scheduled$/);
  await expect(page.getByText('Campaign scheduled')).toBeVisible();
  await expect(page.getByRole('cell', { name: /ann@example.com/ })).toBeVisible();
  await expect(page.getByRole('cell', { name: /bob@example.org/ })).toBeVisible();

  expect(state.scheduleRequests).toHaveLength(1);
  const req = state.scheduleRequests[0]!;
  expect(req.headers['x-csrf-token']).toBe('csrf-e2e');
  expect(req.headers['idempotency-key']).toMatch(/^ui-/);
  expect(req.body.recipients).toEqual(['ann@example.com', 'bob@example.org']);
  const startAt = Date.parse(req.body.startAt as string);
  expect(startAt - Date.now()).toBeGreaterThan(55 * 60_000);

  await page.getByRole('searchbox', { name: 'Search emails' }).fill('bob');
  await expect(page).toHaveURL(/q=bob/);
  await expect(page.getByRole('cell', { name: /ann@example.com/ })).toHaveCount(0);
  await expect(page.getByRole('cell', { name: /bob@example.org/ })).toBeVisible();
});

test('header shows the signed-in user and logout returns to login', async ({ page, isMobile }) => {
  await installMockApi(page);
  await page.goto('/scheduled');
  if (!isMobile) {
    await expect(page.getByText('Ada Lovelace')).toBeVisible();
    await expect(page.getByText('ada@example.com')).toBeVisible();
  }
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test('settings page shows senders and Slack connect', async ({ page, isMobile }) => {
  await installMockApi(page);
  await page.goto('/scheduled');
  if (isMobile) await page.getByRole('button', { name: 'Open menu' }).click();
  await page.getByRole('link', { name: 'Senders & Slack' }).click();
  await expect(page.getByText('sales@ethereal.email', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Connect Slack' })).toBeVisible();
});
