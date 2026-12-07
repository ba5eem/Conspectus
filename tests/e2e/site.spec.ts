import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

/**
 * Public website pages (S32). Always: every page renders its heading and the four-section footer, has no
 * horizontal overflow at phone width, logs no errors, keeps navigation client-side, and has no serious or
 * critical axe violations in either theme. With VISUAL=1: full-page screenshots at desktop, tablet and
 * phone sizes in light and dark themes, for review.
 *   docker compose --profile e2e run --rm -e VISUAL=1 -v "$PWD/artifacts/visual:/app/test-results" e2e \
 *     npx playwright test -c tests/e2e/playwright.config.ts site
 */
const PAGES = ['/about', '/engineering', '/technology', '/benchmarks', '/security', '/privacy', '/terms', '/docs', '/use-cases', '/hire', '/contact'];
const SIZES = { desktop: { width: 1440, height: 900 }, tablet: { width: 834, height: 1112 }, mobile: { width: 390, height: 844 } } as const;

async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.addInitScript((t) => { try { localStorage.setItem('cx-theme', t); } catch { /* */ } }, theme);
}

test('every page renders with heading, footer, metadata and no overflow or errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/tiles|openfreemap|Failed to load resource/i.test(m.text())) errors.push(m.text()); });
  await page.setViewportSize(SIZES.mobile);
  for (const path of PAGES) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }), path).toBeVisible();
    for (const col of ['Product', 'Developers', 'Company', 'Legal']) await expect(page.getByRole('navigation', { name: col }), `${path} ${col}`).toBeVisible();
    expect(await page.title(), path).toContain(path === '/hire' ? 'Hire Baseem' : 'Conspectus');
    const overflow = await page.evaluate(() => (globalThis as any).document.documentElement.scrollWidth - (globalThis as any).document.documentElement.clientWidth);
    expect(overflow, `${path} horizontal overflow`).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
});

test('navigation between pages stays in the app and updates the title', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Developers' }).getByRole('link', { name: 'Engineering' }).click();
  await expect(page).toHaveURL(/\/engineering$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Disposable infrastructure');
  await page.evaluate(() => { (globalThis as any).__marker = 1; });
  await page.getByRole('navigation', { name: 'Company' }).getByRole('link', { name: 'Hire Baseem' }).click();
  await expect(page).toHaveURL(/\/hire$/);
  await expect(page).toHaveTitle(/Hire Baseem/);
  expect(await page.evaluate(() => (globalThis as any).__marker)).toBe(1); // no full reload
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Docs' }).click();
  await expect(page).toHaveTitle(/Developer documentation/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/docs$/);
});

test('the landing page does not download the map; a route chunk that fails to load shows a retry (#70)', async ({ page }) => {
  const scripts: string[] = [];
  page.on('request', (r) => { if (r.resourceType() === 'script') scripts.push(r.url()); });
  await page.goto('/');
  await page.getByRole('heading', { level: 1 }).waitFor();
  expect(scripts.some((u) => /MapView|EventPage|Dashboard|Admin/.test(u))).toBe(false);
  await page.route(/\/assets\/Login-[^/]+\.js$/, (r) => r.abort('internetdisconnected'));
  await page.goto('/login');
  await expect(page.getByTestId('chunk-error')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
});

test('keyboard users can reach and scroll the landing-page telemetry example at phone width (#75)', async ({ page }) => {
  await page.setViewportSize(SIZES.mobile);
  await page.goto('/');
  const code = page.getByRole('region', { name: 'Example telemetry message' });
  await expect(code).toHaveAttribute('tabindex', '0');
  expect(await code.evaluate((el: any) => el.scrollWidth > el.clientWidth)).toBe(true); // clipped at this width
  await code.focus();
  await expect(code).toBeFocused();
  const outline = await code.evaluate((el: any) => (globalThis as any).getComputedStyle(el).outlineStyle);
  expect(outline).not.toBe('none');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('End');
  await expect.poll(() => code.evaluate((el: any) => el.scrollLeft)).toBeGreaterThan(0);
});

for (const theme of ['light', 'dark'] as const) {
  test(`accessibility (${theme}): no serious or critical axe violations`, async ({ page }) => {
    await setTheme(page, theme);
    await page.setViewportSize(SIZES.desktop);
    const report: string[] = [];
    for (const path of ['/', '/free', ...PAGES]) {
      await page.goto(path);
      await page.getByRole('heading', { level: 1 }).waitFor();
      const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
      for (const v of r.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical')) {
        report.push(`${path} ${v.impact} ${v.id}: ${v.help} (${v.nodes.length}) e.g. ${v.nodes[0]?.target.join(' ')}`);
      }
    }
    console.log(`AXE ${theme}\n${report.join('\n') || 'no serious or critical violations'}`);
    expect(report).toEqual([]);
  });
}

test.describe('screenshots', () => {
  test.skip(!process.env.VISUAL, 'screenshots only with VISUAL=1');
  for (const theme of ['light', 'dark'] as const) {
    for (const size of Object.keys(SIZES) as (keyof typeof SIZES)[]) {
      test(`site ${size} ${theme}`, async ({ page }) => {
        await setTheme(page, theme);
        await page.setViewportSize(SIZES[size]);
        for (const path of ['/', ...PAGES]) {
          await page.goto(path);
          await page.getByRole('heading', { level: 1 }).waitFor();
          await page.waitForTimeout(300);
          await page.screenshot({ path: `test-results/site/${size}-${theme}${path === '/' ? '-landing' : path.replace('/', '-')}.png`, fullPage: true });
        }
      });
    }
  }
});
