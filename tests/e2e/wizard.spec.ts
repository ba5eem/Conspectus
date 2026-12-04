import { expect, test } from '@playwright/test';
import { API, client, destroyAll, login } from '../helpers.ts';

/**
 * Creation wizard behaviour from GitHub issues #25, #27–#32: Venice default, no past starts, end capped at
 * the live limit with a pointer to the limits page, device cap, interval buttons, field preview, review blocks,
 * and picking a day on the availability calendar. Creates nothing.
 */
const pad = (n: number) => String(n).padStart(2, '0');
const local = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

test('wizard guards dates, limits devices, offers interval buttons and previews fields', async ({ page, context }) => {
  const cookie = await login('e2e-wizard-ux@example.test');
  const [name, value] = cookie.split('=');
  await context.addCookies([{ name, value, url: API }]);
  await destroyAll(client(cookie));
  await page.goto('/app');
  const wizard = page.getByTestId('create-wizard');
  await wizard.getByLabel('Name', { exact: true }).fill('Lagoon survey');
  await page.getByTestId('wizard-next').click();

  // #32: a past start moves to the earliest start instead of failing at review.
  await page.getByTestId('starts-at').fill('2020-01-01T10:00');
  await expect(page.getByTestId('schedule-note')).toContainText('can’t be in the past');
  expect(new Date(await page.getByTestId('starts-at').inputValue()).getTime()).toBeGreaterThan(Date.now());

  // #27: the end is capped at 3 days after the start, with a pointer to the limits page.
  const start = new Date(Date.now() + 2 * 86400_000); start.setHours(9, 0, 0, 0);
  await page.getByTestId('starts-at').fill(local(start));
  await page.getByTestId('ends-at').fill(local(new Date(start.getTime() + 6 * 86400_000)));
  await expect(page.getByTestId('schedule-note')).toContainText('up to 3 days');
  await expect(page.getByTestId('schedule-note').getByRole('link', { name: 'Why these limits' })).toHaveAttribute('href', '/free');
  expect(await page.getByTestId('ends-at').inputValue()).toBe(local(new Date(start.getTime() + 3 * 86400_000)));
  await page.getByTestId('wizard-next').click();

  // #29: devices capped at 100 with a pointer to the limits page; interval chosen with buttons (free-tier minimum first).
  await wizard.getByRole('spinbutton', { name: 'Expected devices' }).fill('2000');
  await expect(wizard.getByRole('spinbutton', { name: 'Expected devices' })).toHaveValue('100');
  await expect(wizard.getByText('can have up to 100 devices')).toBeVisible();
  const intervals = page.getByTestId('interval-pick').getByRole('button');
  await expect(intervals.first()).toHaveText('10 s');
  await page.getByTestId('interval-pick').getByRole('button', { name: '30 s' }).click();
  await expect(page.getByTestId('interval-pick').getByRole('button', { name: '30 s' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('schema-preset').selectOption({ label: 'Weather stations (8 fields)' });
  await expect(page.getByTestId('field-preview').locator('.field-tile')).toHaveCount(8);
  await page.getByTestId('wizard-next').click();

  // #25 / #30: the map step defaults to Venice.
  await expect(wizard.getByLabel('Latitude')).toHaveValue('45.4044247');
  await expect(wizard.getByLabel('Longitude')).toHaveValue('12.222526');
  await page.getByTestId('wizard-next').click();
  await page.getByTestId('wizard-next').click();

  // #31: review as blocks.
  const review = page.getByTestId('review');
  await expect(review.locator('.review-block')).toHaveCount(6);
  await expect(review).toContainText('3 days');
  await expect(review).toContainText('every 30 s');
});

test('picking a day on the availability calendar starts the event on it', async ({ page, context }) => {
  const cookie = await login('e2e-wizard-ux@example.test');
  const [name, value] = cookie.split('=');
  await context.addCookies([{ name, value, url: API }]);
  await page.goto('/app');
  const day = page.getByTestId('capacity-calendar').getByRole('button').nth(5);
  const label = (await day.getAttribute('aria-label'))!;
  const date = label.slice(0, 10);
  await day.click();
  await expect(page.getByTestId('starts-at')).toHaveValue(`${date}T09:00`);
});

test('an example calendar shows a busy month, always labelled as sample data (#28)', async ({ page, context }) => {
  await page.goto('/demo');
  const demo = page.getByTestId('example-calendar');
  await expect(demo).toContainText('Sample data, not real bookings');
  const days = demo.getByTestId('example-calendar-days');
  await expect(days.locator('.cal-day.partial').first()).toBeVisible();
  await expect(days.locator('.cal-day.full')).toHaveCount(3);
  await expect(days.locator('.cal-day.mine')).toHaveCount(3);
  await expect(days.locator('.cal-day').first()).toBeDisabled();

  const cookie = await login('e2e-wizard-ux@example.test');
  const [name, value] = cookie.split('=');
  await context.addCookies([{ name, value, url: API }]);
  await page.goto('/app');
  await page.getByText('What does a busy calendar look like?').click();
  await expect(page.getByTestId('example-calendar')).toContainText('Sample data');
});
