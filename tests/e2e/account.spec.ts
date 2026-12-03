import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { API, login, uniq } from '../helpers.ts';

/** Account page and self-service deletion on the website (I1, ADR 0040). */
test('account page deletes the account after the email is retyped', async ({ page, context }) => {
  const email = `${uniq('e2e-acct')}@example.test`;
  const [name, value] = (await login(email)).split('=');
  await context.addCookies([{ name, value, url: API }]);
  await page.goto('/app');
  await page.getByTestId('account-link').click();
  await expect(page).toHaveURL(/\/app\/account$/);
  await expect(page.getByTestId('account-email')).toHaveText(email);
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(axe.violations.filter((v) => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual([]);

  const button = page.getByRole('button', { name: 'Delete my account' });
  await expect(button).toBeDisabled();
  await page.getByTestId('delete-confirm').fill('wrong@example.test');
  await expect(button).toBeDisabled();
  await page.getByTestId('delete-confirm').fill(email);
  await button.click();
  await expect(page).toHaveURL(/\/$/);
  expect((await page.request.get('/api/auth/me')).status()).toBe(401);
});
