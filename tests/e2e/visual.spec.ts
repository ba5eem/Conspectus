import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { client, destroyAll, ingest, login, waitForState } from '../helpers.ts';

/**
 * Visual review harness (S26): real screenshots of the key screens at desktop, tablet and phone sizes in
 * light and dark themes, plus an axe accessibility scan. Run on demand:
 *   docker compose --profile e2e run --rm -e VISUAL=1 -v "$PWD/artifacts/visual:/app/test-results" e2e \
 *     npx playwright test -c tests/e2e/playwright.config.ts visual
 */
test.skip(!process.env.VISUAL, 'visual review runs only with VISUAL=1');
const API = process.env.API_URL ?? 'http://api:3000';
const SIZES = { desktop: { width: 1440, height: 900 }, tablet: { width: 834, height: 1112 }, mobile: { width: 390, height: 844 } } as const;
const THEMES = ['light', 'dark'] as const;

let eventId = '';
let cookie = '';

test.beforeAll(async () => {
  cookie = await login('visual-review@example.test');
  const c = client(cookie);
  await destroyAll(c);
  const r = await c.post('/api/events', { name: 'Coastal drone survey', slug: `coastal-${Date.now().toString(36)}`, description: 'Marine Robotics Lab · transect flights',
    startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3 * 3600_000), preflightSeconds: 900, timezone: 'Asia/Manila', expectedDevices: 12, expectedIntervalSeconds: 5,
    mapCenter: { lat: 10.3105, lon: 123.9784, zoom: 14 } });
  eventId = r.body.event.id;
  const ev = await waitForState(c, eventId, ['preflight', 'active']);
  await c.put(`/api/events/${eventId}/schema`, { fields: [
    { name: 'lat', type: 'number', label: 'Latitude', unit: '°' }, { name: 'lon', type: 'number', label: 'Longitude', unit: '°' },
    { name: 'alt', type: 'number', label: 'Altitude', unit: 'm' }, { name: 'battery', type: 'number', label: 'Battery', unit: '%', min: 0, max: 100, warningMin: 25, visualization: 'gauge' },
    { name: 'temperature', type: 'number', label: 'Air temperature', unit: '°C', warningMax: 35 }, { name: 'mode', type: 'string', label: 'Flight mode', enum: ['AUTO', 'LOITER', 'RTL'] },
  ], mapping: { latitude: 'lat', longitude: 'lon', altitude: 'alt', battery: 'battery' } });
  const g = await c.post(`/api/events/${eventId}/groups`, { name: 'Survey wing', color: '#2a78d6' });
  await c.post(`/api/events/${eventId}/geofences`, { name: 'Survey area', coordinates: [[123.972, 10.306], [123.985, 10.306], [123.985, 10.316], [123.972, 10.316], [123.972, 10.306]] });
  await c.post(`/api/events/${eventId}/rules`, { kind: 'threshold', name: 'Low battery', field: 'battery', op: '<', threshold: 25, severity: 'critical' });
  await c.post(`/api/events/${eventId}/rules`, { kind: 'offline', name: 'Silent drone', durationSeconds: 300, severity: 'warning' });
  const now = Date.now();
  for (let d = 0; d < 6; d++) {
    const key = `drone-${String(d + 1).padStart(2, '0')}`;
    const tok = (await c.post(`/api/events/${eventId}/devices`, { deviceId: key, name: `Survey drone ${d + 1}` })).body.device.token;
    const msgs = Array.from({ length: 20 }, (_, i) => ({ message_id: `${key}-${i}`, timestamp: new Date(now - (20 - i) * 5000).toISOString(),
      lat: 10.3105 + 0.004 * Math.sin(i / 4 + d), lon: 123.9784 + 0.006 * Math.cos(i / 4 + d), alt: 40 + d * 6 + i, battery: 92 - d * 14 - i, temperature: 27 + d + i / 10, mode: i % 7 ? 'AUTO' : 'LOITER' }));
    await ingest(ev.slug, tok, msgs);
  }
  await c.put(`/api/events/${eventId}/groups/${g.body.group.id}/devices`, { deviceIds: ['drone-01', 'drone-02', 'drone-03'] });
  await new Promise((r) => setTimeout(r, 3000));
});

test.afterAll(async () => { await destroyAll(client(cookie)); }); // frees the environment for other suites

async function prepare(page: Page, theme: 'light' | 'dark', size: keyof typeof SIZES) {
  await page.setViewportSize(SIZES[size]);
  await page.addInitScript((t) => { try { localStorage.setItem('cx-theme', t); } catch { /* */ } }, theme);
  const [name, value] = cookie.split('=');
  await page.context().addCookies([{ name, value, url: API }]);
}
const shot = (page: Page, name: string) => page.screenshot({ path: `test-results/${name}.png`, fullPage: !name.includes('map') });

for (const theme of THEMES) {
  for (const size of Object.keys(SIZES) as (keyof typeof SIZES)[]) {
    test(`screens ${size} ${theme}`, async ({ page }) => {
      await prepare(page, theme, size);
      await page.goto('/');
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
      await shot(page, `${size}-${theme}-landing`);
      await page.goto('/app');
      await expect(page.getByTestId('create-wizard')).toBeVisible();
      await shot(page, `${size}-${theme}-dashboard`);
      await page.goto(`/app/events/${eventId}`);
      for (const [tab, wait] of [['Map', 'map'], ['Overview', 'overview'], ['Alerts & rules', 'rule-list'], ['Devices', 'connect-panel'], ['Simulate', 'simulation-list'], ['Data', 'inspector']] as const) {
        await page.getByRole('tab', { name: tab, exact: true }).click();
        await expect(page.getByTestId(wait)).toBeVisible();
        await page.waitForTimeout(tab === 'Map' ? 3500 : 1200); // tiles / data
        await shot(page, `${size}-${theme}-event-${tab.split(' ')[0].toLowerCase()}${tab === 'Map' ? '-map' : ''}`);
      }
      if (size === 'desktop') {
        await page.goto('/status'); await page.waitForTimeout(800); await shot(page, `${size}-${theme}-status`);
        await page.goto('/demo'); await page.waitForTimeout(800); await shot(page, `${size}-${theme}-demo`);
      }
    });
  }
}

test('accessibility: no serious or critical axe violations on key pages', async ({ page }) => {
  await prepare(page, 'light', 'desktop');
  const report: string[] = [];
  for (const [path, ready] of [['/', 'h1'], ['/login', 'input'], ['/app', '[data-testid=create-wizard]'], [`/app/events/${eventId}`, '[role=tablist]'], ['/status', 'h1']] as const) {
    await page.goto(path);
    await page.locator(ready).first().waitFor();
    const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).exclude('.maplibregl-canvas').analyze();
    for (const v of r.violations.filter((x) => x.impact === 'serious' || x.impact === 'critical')) {
      report.push(`${path} ${v.impact} ${v.id}: ${v.help} (${v.nodes.length}) e.g. ${v.nodes[0]?.target.join(' ')}`);
    }
  }
  console.log(`AXE\n${report.join('\n') || 'no serious or critical violations'}`);
  expect(report).toEqual([]);
});
