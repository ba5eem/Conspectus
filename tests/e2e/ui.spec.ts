import { expect, test } from '@playwright/test';
import { API, client, destroyAll, ingest, login, readCode, waitForState } from '../helpers.ts';

/** Browser tests for M1 items 1 (sign-in UI), 7 (live map + device detail), 12 (landing page) and S3 (live push). */

test('landing page is branded and links to sign-in', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/^Conspectus/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Your entire field operation. One unified view.');
  await expect(page.getByText('Observe. Analyze. Discover.').first()).toBeVisible();
  await expect(page.getByText('Isolated by design')).toBeVisible();
  await page.getByRole('link', { name: 'Start a research event' }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test('passwordless sign-in through the UI', async ({ page }) => {
  const email = `e2e-ui-${Date.now()}@example.test`;
  await page.goto('/login');
  await page.getByPlaceholder('you@university.edu').fill(email);
  const t = Date.now();
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await expect(page.getByRole('heading', { name: 'Check your email' })).toBeVisible();
  await page.getByPlaceholder('123456').fill(await readCode(email, t));
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Your research events' })).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();
});

test('live map shows devices, updates, and opens the device detail panel', async ({ page, context }) => {
  const cookie = await login('e2e-map@example.test');
  const c = client(cookie);
  await destroyAll(c);
  const center = { lat: 10.3105, lon: 123.9784 };
  const r = await c.post('/api/events', {
    name: 'E2E map', slug: `e2e-map-${Date.now().toString(36)}`, startsAt: new Date(Date.now() + 2000),
    endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600, mapCenter: { ...center, zoom: 14 },
  });
  expect(r.status).toBe(201);
  const ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
  try {
    await c.put(`/api/events/${ev.id}/schema`, {
      fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'temperature', type: 'number', unit: '°C', warningMax: 40 }],
      mapping: { latitude: 'lat', longitude: 'lon' },
    });
    const dev = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'drone-e2e', name: 'E2E drone' })).body.device;

    const [name, value] = cookie.split('=');
    await context.addCookies([{ name, value, url: API }]);
    await page.goto(`/app/events/${ev.id}`);
    await expect(page.locator('.maplibregl-canvas')).toBeVisible();
    const box = await page.locator('[data-testid="map"]').boundingBox();
    expect(box!.height).toBeGreaterThan(300);

    // Live update: telemetry ingested after the page loaded is pushed over the live WebSocket (ADR 0010),
    // with no polling requests while the socket is up.
    await expect(page.getByTestId('live-status')).toHaveAttribute('data-mode', 'live', { timeout: 15_000 });
    const polls: string[] = [];
    page.on('request', (req) => { if (/\/api\/events\/[^/]+\/(state|alerts)$/.test(new URL(req.url()).pathname)) polls.push(req.url()); });
    const sent = await ingest(ev.slug, dev.token, { message_id: 'e2e-1', timestamp: new Date().toISOString(), lat: center.lat, lon: center.lon, temperature: 42.5 });
    expect(sent.body.accepted).toBe(1);
    await expect(page.locator('.stats')).toContainText('1accepted', { timeout: 5_000 });
    expect(polls).toEqual([]);

    await page.getByRole('button', { name: /drone-e2e/ }).click();
    const detail = page.getByTestId('device-detail');
    await expect(detail).toContainText('drone-e2e');
    await expect(detail).toContainText('42.5 °C');
    await expect(detail).toContainText('10.31050, 123.97840');
    await expect(detail.locator('tr.warn')).toContainText('temperature');
    await page.screenshot({ path: 'test-results/event-map.png' });

    // Device pop-up on the map (issue #24): opens on selection, shows values with the warning, and re-opens
    // when the device itself is clicked on the map after closing it.
    const popup = page.getByTestId('device-popup');
    await expect(popup).toContainText('drone-e2e');
    await expect(popup).toContainText('42.5 °C ⚠');
    await expect(popup).toContainText('online');
    await page.locator('.cx-popup .maplibregl-popup-close-button').click();
    await expect(popup).toHaveCount(0);
    const mapBox = (await page.locator('[data-testid="map"] canvas').boundingBox())!;
    await page.mouse.click(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2);
    await expect(popup).toContainText('drone-e2e');
    await page.screenshot({ path: 'test-results/event-map-popup.png' });

    // Historical playback (S5): a separate, clearly labelled mode with a scrubber, values and annotations.
    await ingest(ev.slug, dev.token, { message_id: 'e2e-2', timestamp: new Date(Date.now() + 10_000).toISOString(), lat: center.lat + 0.002, lon: center.lon + 0.002, temperature: 30 });
    await page.getByRole('tab', { name: 'Playback', exact: true }).click();
    await expect(page.getByTestId('playback-banner')).toContainText('These are not current positions');
    const scrubber = page.getByTestId('scrubber');
    await expect(scrubber).toBeVisible();
    await scrubber.focus();
    await scrubber.press('End');
    await expect(page.getByTestId('playback-values')).toContainText('30 °C');
    await scrubber.press('Home'); // range starts on the whole second before the first measurement
    await expect(page.getByTestId('playback-values')).toContainText('no data yet');
    await scrubber.press('ArrowRight');
    await expect(page.getByTestId('playback-values')).toContainText('42.5 °C');
    await page.getByPlaceholder(/^Note at/).fill('Drone launched');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByTestId('annotations')).toContainText('Drone launched');
    await page.screenshot({ path: 'test-results/event-playback.png' });

    // Analytics (S6): computed on demand by the event worker, with methods and limitations.
    await page.getByRole('tab', { name: 'Analytics', exact: true }).click();
    await page.getByTestId('run-analytics').click();
    await expect(page.getByTestId('analytics-status')).toContainText('Generated', { timeout: 30_000 });
    await expect(page.getByTestId('analytics-overview')).toContainText('2messages');
    await expect(page.getByTestId('analytics-devices')).toContainText('drone-e2e');
    await expect(page.getByTestId('trend-chart').locator('svg')).toBeVisible();
    await expect(page.getByTestId('limitations')).toContainText('bounded diagnostic store');
    await page.screenshot({ path: 'test-results/event-analytics.png', fullPage: true });

    // PDF report (S7): generated by the event worker, then previewable and downloadable.
    await page.getByRole('tab', { name: 'Reports', exact: true }).click();
    await page.getByTestId('generate-report').click();
    const preview = page.getByTestId('reports').getByRole('link', { name: 'Preview' });
    await expect(preview).toBeVisible({ timeout: 60_000 });
    const pdf = await page.request.get(await preview.getAttribute('href') as string);
    expect(pdf.headers()['content-type']).toBe('application/pdf');
    expect((await pdf.body()).subarray(0, 5).toString()).toBe('%PDF-');

    // Complete event archive (S8): built by the event worker, downloadable from the Data tab.
    await page.getByRole('tab', { name: 'Data', exact: true }).click();
    await page.getByTestId('request-archive').click();
    const dl = page.getByTestId('archives').getByRole('link', { name: 'Download' });
    await expect(dl).toBeVisible({ timeout: 90_000 });
    const zip = await page.request.get(await dl.getAttribute('href') as string);
    expect(zip.headers()['content-type']).toBe('application/zip');
    expect((await zip.body()).subarray(0, 2).toString()).toBe('PK');

    // LoRaWAN integration (S9): created from the Data tab, token shown once with the webhook URL.
    await page.getByTestId('create-integration').click();
    // The event DB can still be busy right after the archive build on a loaded host.
    await expect(page.getByTestId('integration-token')).toContainText('cxi_', { timeout: 20_000 });
    await expect(page.getByTestId('lorawan')).toContainText(`${ev.slug}.conspectus.localhost`);
  } finally {
    await destroyAll(c);
  }
});

test('an observer sees a read-only dashboard; the owner manages the team', async ({ page, context }) => {
  const owner = client(await login('e2e-team-owner@example.test'));
  await destroyAll(owner);
  const r = await owner.post('/api/events', { name: 'E2E team', slug: `e2e-team-${Date.now().toString(36)}`, startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
  const ev = await waitForState(owner, r.body.event.id, ['preflight', 'active']);
  try {
    expect((await owner.post(`/api/events/${ev.id}/members`, { email: 'e2e-team-observer@example.test', role: 'observer' })).status).toBe(201);
    const cookie = await login('e2e-team-observer@example.test');
    const [name, value] = cookie.split('=');
    await context.addCookies([{ name, value, url: API }]);
    await page.goto(`/app/events/${ev.id}`);
    await expect(page.getByTestId('observer-note')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Settings', exact: true })).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Team', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Draw geofence' })).toHaveCount(0);
    await page.getByRole('tab', { name: 'Data', exact: true }).click();
    await expect(page.getByText('Raw data exports, archives and network-server integrations are available to the event owner')).toBeVisible();
    await expect(page.getByRole('link', { name: /Raw JSONL/ })).toHaveCount(0);
  } finally {
    await destroyAll(owner);
  }
});

test('a public event is viewable without signing in and discloses what it shows', async ({ page }) => {
  const owner = client(await login('e2e-public-owner@example.test'));
  await destroyAll(owner);
  const slug = `e2e-pub-${Date.now().toString(36)}`;
  const r = await owner.post('/api/events', { name: 'E2E public', slug, startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600, mapCenter: { lat: 10.31, lon: 123.97, zoom: 13 } });
  const ev = await waitForState(owner, r.body.event.id, ['preflight', 'active']);
  try {
    await owner.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'temperature', type: 'number', unit: '°C' }, { name: 'hidden', type: 'number' }], mapping: { latitude: 'lat', longitude: 'lon' } });
    const dev = (await owner.post(`/api/events/${ev.id}/devices`, { deviceId: 'pub-drone' })).body.device;
    await ingest(slug, dev.token, { message_id: 'p1', timestamp: new Date().toISOString(), lat: 10.31, lon: 123.97, temperature: 27.5, hidden: 123 });
    expect((await owner.patch(`/api/events/${ev.id}/visibility`, { visibility: 'public', public: { fields: ['temperature'], alerts: false } })).status).toBe(200);
    await page.goto(`/p/${slug}`); // no cookie: anonymous visitor
    await expect(page.getByTestId('public-badge')).toHaveText('Public read-only view');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('E2E public');
    await expect(page.getByTestId('public-devices')).toContainText('27.5 °C', { timeout: 15_000 });
    await expect(page.getByTestId('public-devices')).not.toContainText('123');
    await expect(page.getByTestId('public-disclosure')).toContainText('Latest values of: temperature');
    await expect(page.locator('.maplibregl-canvas')).toBeVisible();
    await page.screenshot({ path: 'test-results/public-event.png' });
  } finally {
    await destroyAll(owner);
  }
});

test('platform admin dashboard: overview, resources and settings', async ({ page, context }) => {
  const adminEmail = (process.env.PLATFORM_ADMIN_EMAILS ?? 'platform-admin@example.test').split(',')[0].trim();
  const cookie = await login(adminEmail);
  const [name, value] = cookie.split('=');
  await context.addCookies([{ name, value, url: API }]);
  await page.goto('/app');
  await page.getByTestId('admin-link').click();
  await expect(page.getByRole('heading', { name: 'Platform administration' })).toBeVisible();
  await expect(page.getByTestId('admin-tiles')).toContainText('capacity in use now');
  await expect(page.getByTestId('admin-health')).toContainText('ok');
  await page.getByRole('button', { name: 'Resources', exact: true }).click();
  await expect(page.getByTestId('admin-resources')).toContainText('memory of', { timeout: 60_000 });
  await page.screenshot({ path: 'test-results/admin-resources.png', fullPage: true });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await expect(page.getByTestId('admin-settings')).toContainText('Maintenance mode');
  await page.getByRole('button', { name: 'Audit log', exact: true }).click();
  await expect(page.getByTestId('admin-audit')).toBeVisible();
});

test('public status page and in-app feedback with diagnostics preview', async ({ page, context }) => {
  await page.goto('/status'); // anonymous
  await expect(page.getByTestId('status-components')).toContainText('Device ingestion');
  await expect(page.getByTestId('status-overall')).toBeVisible();
  await page.screenshot({ path: 'test-results/status.png' });
  const cookie = await login('e2e-feedback@example.test');
  const [name, value] = cookie.split('=');
  await context.addCookies([{ name, value, url: API }]);
  await page.goto('/app');
  await page.getByTestId('feedback-open').click();
  await page.getByLabel('Message').fill('The legend overlaps the scale bar');
  await page.getByTestId('feedback-diag').check();
  await expect(page.getByTestId('feedback-preview')).toContainText('"viewport"');
  await expect(page.getByTestId('feedback-preview')).not.toContainText('cx_session');
  await page.getByTestId('feedback-send').click();
  await expect(page.getByTestId('feedback-done')).toContainText('Thank you');
});

test('a visitor launches the live demo from the landing page without signing in', async ({ page }) => {
  test.setTimeout(240_000);
  const admin = client(await login((process.env.PLATFORM_ADMIN_EMAILS ?? 'platform-admin@example.test').split(',')[0].trim()));
  await admin.put('/api/admin/settings', { demo: { enabled: true, scenarios: ['drones'] } });
  try {
    await page.goto('/');
    await page.getByTestId('launch-demo').click();
    await expect(page.getByTestId('demo-list')).toContainText('Drone search exercise');
    await page.getByTestId('open-drones').click();
    await expect(page.getByTestId('demo-devices')).toContainText('Drone 5', { timeout: 150_000 });
    await expect(page.getByTestId('demo-banner')).toContainText('synthetic data');
    await expect(page.locator('.maplibregl-canvas')).toBeVisible();
    await page.waitForTimeout(8000); // a few more ticks for trails
    await page.screenshot({ path: 'test-results/demo.png' });
    await page.getByTestId('demo-replay').click();
    await expect(page.getByTestId('demo-banner')).toContainText('Replay');
  } finally {
    await admin.put('/api/admin/settings', { demo: { enabled: false, scenarios: ['drones'] } });
  }
});

test('device groups: create a group, set members, filter the map', async ({ page, context }) => {
  const cookie = await login('e2e-groups@example.test');
  const owner = client(cookie);
  await destroyAll(owner);
  const r = await owner.post('/api/events', { name: 'E2E groups', slug: `e2e-grp-${Date.now().toString(36)}`, startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
  const ev = await waitForState(owner, r.body.event.id, ['preflight', 'active']);
  try {
    await owner.post(`/api/events/${ev.id}/devices/csv`, 'device_id\nalpha\nbravo\ncharlie\n');
    const [name, value] = cookie.split('=');
    await context.addCookies([{ name, value, url: API }]);
    await page.goto(`/app/events/${ev.id}`);
    await page.getByRole('tab', { name: 'Devices', exact: true }).click();
    await page.getByTestId('group-name').fill('Recon');
    await page.getByRole('button', { name: 'Add group' }).click();
    await page.getByTestId('groups').getByRole('button', { name: 'Members' }).click();
    await page.getByTestId('groups').getByLabel('alpha').check();
    await page.getByTestId('groups').getByLabel('charlie').check();
    await page.getByTestId('save-members').click();
    await expect(page.getByTestId('groups')).toContainText('2 device(s): alpha, charlie');
    await page.getByRole('tab', { name: 'Map', exact: true }).click();
    const chips = page.getByTestId('group-filter');
    await expect(chips).toContainText('Recon');
    await chips.getByRole('button', { name: 'Recon' }).click();
    await expect(page.locator('.side .device-row')).toHaveCount(2);
    await chips.getByRole('button', { name: 'All' }).click();
    await expect(page.locator('.side .device-row')).toHaveCount(3);
  } finally {
    await destroyAll(owner);
  }
});

test('event templates: pick a starter template when creating an event', async ({ page, context }) => {
  const cookie = await login('e2e-templates@example.test');
  const [name, value] = cookie.split('=');
  await context.addCookies([{ name, value, url: API }]);
  await page.goto('/app');
  await page.getByTestId('template-select').selectOption({ label: 'Environmental monitoring' });
  await expect(page.getByTestId('template-summary')).toContainText('pm25');
  // The creation wizard (S23) carries the template's map view to its Map step.
  await page.getByLabel('Name', { exact: true }).fill('Template check');
  for (let i = 0; i < 3; i++) await page.getByTestId('wizard-next').click();
  await expect(page.getByLabel('Latitude')).toHaveValue('45.8326'); // prefilled from the template
});

test('creation wizard: guided steps, live capacity check, schema preset, collaborators, then the event page', async ({ page, context }) => {
  const email = 'e2e-wizard@example.test';
  const cookie = await login(email);
  const [name, value] = cookie.split('=');
  await context.addCookies([{ name, value, url: API }]);
  const c = client(cookie);
  await destroyAll(c);
  await page.goto('/app');
  const wizard = page.getByTestId('create-wizard');
  await wizard.getByLabel('Name', { exact: true }).fill(`Wizard survey ${Date.now().toString(36)}`);
  await expect(wizard.getByLabel('Event address')).toHaveValue(/^wizard-survey-/); // derived from the name
  await page.getByTestId('wizard-next').click();
  await expect(page.getByTestId('capacity-check')).toContainText('Capacity available');
  await page.getByTestId('wizard-next').click();
  await page.getByTestId('schema-preset').selectOption({ label: 'Weather stations (8 fields)' });
  await page.getByTestId('wizard-next').click();
  await page.getByTestId('wizard-next').click(); // map: keep the default centre
  await wizard.getByLabel('Collaborator email').fill('e2e-wizard-observer@example.test');
  await wizard.getByRole('button', { name: 'Add' }).click();
  await page.getByTestId('wizard-next').click();
  await expect(wizard).toContainText('1 collaborator');
  await page.getByTestId('wizard-create').click();
  await page.waitForURL(/\/app\/events\//);
  const id = page.url().split('/app/events/')[1].split('?')[0];
  const ev = (await c.get(`/api/events/${id}`)).body.event;
  expect(ev.expectedIntervalSeconds).toBe(10); // wizard default = free-tier minimum (ADR 0034)
  expect((await c.get(`/api/events/${id}/members`)).body.members.map((m: any) => m.email)).toEqual(['e2e-wizard-observer@example.test']);
  await destroyAll(c);
});

test('researcher simulator from the dashboard: start, watch it in the inspector and overview, stop', async ({ page, context }) => {
  const cookie = await login('e2e-sim@example.test');
  const [name, value] = cookie.split('=');
  await context.addCookies([{ name, value, url: API }]);
  const c = client(cookie);
  await destroyAll(c);
  const r = await c.post('/api/events', { name: 'E2E sim', slug: `e2e-sim-${Date.now().toString(36)}`, startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600, mapCenter: { lat: 10.31, lon: 123.97, zoom: 14 } });
  await waitForState(c, r.body.event.id, ['preflight', 'active']);
  await c.put(`/api/events/${r.body.event.id}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'battery', type: 'number' }], mapping: { latitude: 'lat', longitude: 'lon', battery: 'battery' } });
  await page.goto(`/app/events/${r.body.event.id}`);
  await page.getByRole('tab', { name: 'Simulate', exact: true }).click();
  const form = page.getByTestId('simulation-form');
  await form.getByLabel('Devices').fill('3');
  await form.getByLabel('Every (s)').fill('10'); // free tier minimum (ADR 0034)
  await page.getByTestId('sim-scenario').selectOption('formation');
  await form.getByRole('button', { name: 'Start simulation' }).click();
  await expect(page.getByTestId('simulation-list')).toContainText('running');
  await expect(page.getByTestId('simulation-list')).toContainText(/[1-9]\d* accepted/, { timeout: 20_000 });
  await page.getByRole('tab', { name: 'Data', exact: true }).click();
  await expect(page.getByTestId('inspector')).toContainText('sim', { timeout: 10_000 });
  await page.getByRole('tab', { name: 'Overview', exact: true }).click();
  await expect(page.getByTestId('overview')).toContainText('Devices online');
  await page.getByRole('tab', { name: 'Simulate', exact: true }).click();
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(page.getByTestId('simulation-list')).toContainText('stopped');
  await destroyAll(c);
});

test('map tools: measure, draw a circle geofence, switch basemap, cluster, import GeoJSON overlay', async ({ page, context }) => {
  const cookie = await login('e2e-maptools@example.test');
  const [name, value] = cookie.split('=');
  await context.addCookies([{ name, value, url: API }]);
  const c = client(cookie);
  await destroyAll(c);
  const r = await c.post('/api/events', { name: 'E2E map tools', slug: `e2e-map-${Date.now().toString(36)}`, startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600, mapCenter: { lat: 10.31, lon: 123.97, zoom: 14 } });
  const ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
  await c.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'lat', type: 'number' }, { name: 'lon', type: 'number' }, { name: 'alt', type: 'number' }], mapping: { latitude: 'lat', longitude: 'lon', altitude: 'alt' } });
  for (const [i, d] of ['m-1', 'm-2', 'm-3'].entries()) {
    const tok = (await c.post(`/api/events/${ev.id}/devices`, { deviceId: d })).body.device.token;
    await ingest(ev.slug, tok, { message_id: `${d}-1`, timestamp: new Date().toISOString(), lat: 10.31 + i * 0.001, lon: 123.97, alt: 20 + i * 10 });
  }
  await page.goto(`/app/events/${ev.id}`);
  await page.getByRole('tab', { name: 'Map', exact: true }).click();
  const map = page.getByTestId('map');
  await expect(map.locator('canvas')).toBeVisible();
  const box = (await map.boundingBox())!;
  const at = (fx: number, fy: number) => page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  // Distance measurement
  await page.getByTestId('tool-measure-line').click();
  await at(0.4, 0.5); await at(0.6, 0.5);
  await expect(page.getByTestId('measurement')).toContainText(/\d+(\.\d+)? (m|km)/);
  await page.getByRole('button', { name: 'Done' }).click();
  // Circle geofence
  await page.getByTestId('tool-circle').click();
  await at(0.5, 0.55); await at(0.58, 0.55);
  await expect(page.getByTestId('measurement')).toContainText('radius');
  await page.getByTestId('tool-panel').getByLabel('Name').fill('Landing zone');
  await page.getByTestId('tool-save').click();
  await expect(page.getByTestId('tool-msg')).toContainText('Saved "Landing zone"');
  // Basemap and clustering
  await page.getByTestId('basemap').selectOption('dark');
  await page.getByTestId('cluster-toggle').check();
  await page.getByTestId('fit-devices').click();
  // GeoJSON import as overlay
  await page.getByTestId('import-file').setInputFiles({ name: 'route.geojson', mimeType: 'application/geo+json', buffer: Buffer.from(JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: 'Survey line' }, geometry: { type: 'LineString', coordinates: [[123.965, 10.305], [123.975, 10.315]] } }] })) });
  await page.getByTestId('import-overlay').click();
  await expect(page.getByTestId('tool-msg')).toContainText('Imported 1 overlay');
  await page.screenshot({ path: 'test-results/map-tools.png' });
  // 3D: terrain (when an elevation provider is configured) and altitude columns.
  const terrain = page.getByTestId('map-toolbar').getByLabel('Terrain');
  if (await terrain.isEnabled()) await terrain.check();
  await page.getByTestId('map-toolbar').getByLabel('Altitude 3D').check();
  await page.waitForTimeout(2500);
  await page.screenshot({ path: 'test-results/map-3d.png' });
  const fences = (await c.get(`/api/events/${ev.id}/geofences`)).body.geofences;
  expect(fences.map((g: any) => g.name)).toEqual(['Landing zone']);
  expect(fences[0].geometry.coordinates[0]).toHaveLength(65);
  expect((await c.get(`/api/events/${ev.id}/map-features`)).body.features.map((f: any) => f.name)).toEqual(['Survey line']);
  await page.getByRole('tab', { name: 'Geofences', exact: true }).click();
  await expect(page.getByTestId('geofence-list').getByLabel('Geofence name')).toHaveValue('Landing zone');
  await destroyAll(c);
});

test('geofences and markers can be deleted: by clicking them on the map, or from the Geofences tab', async ({ page, context }) => {
  const cookie = await login('e2e-fence-delete@example.test');
  const [name, value] = cookie.split('=');
  await context.addCookies([{ name, value, url: API }]);
  const c = client(cookie);
  await destroyAll(c);
  const r = await c.post('/api/events', { name: 'E2E delete shapes', slug: `e2e-del-${Date.now().toString(36)}`, startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600, mapCenter: { lat: 10.31, lon: 123.97, zoom: 14 } });
  const ev = await waitForState(c, r.body.event.id, ['preflight', 'active']);
  // A square zone around the map centre, and a marker away from it.
  const d = 0.004;
  expect((await c.post(`/api/events/${ev.id}/geofences`, { name: 'Pit lane', coordinates: [[123.97 - d, 10.31 - d], [123.97 + d, 10.31 - d], [123.97 + d, 10.31 + d], [123.97 - d, 10.31 + d], [123.97 - d, 10.31 - d]] })).status).toBeLessThan(300);
  expect((await c.post(`/api/events/${ev.id}/map-features`, { kind: 'marker', name: 'Start buoy', geometry: { type: 'Point', coordinates: [123.99, 10.32] } })).status).toBeLessThan(300);

  await page.goto(`/app/events/${ev.id}`);
  await page.getByRole('tab', { name: 'Map', exact: true }).click();
  const map = page.getByTestId('map');
  await expect(map.locator('canvas')).toBeVisible();
  const box = (await map.boundingBox())!;
  // Clicking inside the zone opens its pop-up; Delete asks once more before deleting.
  await expect(async () => {
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(page.getByTestId('shape-popup')).toContainText('Pit lane', { timeout: 1000 });
  }).toPass({ timeout: 15_000 });
  await page.getByTestId('shape-delete').click();
  await expect(page.getByTestId('shape-delete')).toHaveText('Delete for good?');
  await page.getByTestId('shape-delete').click();
  await expect(page.getByTestId('shape-popup')).toHaveCount(0);
  await expect.poll(async () => (await c.get(`/api/events/${ev.id}/geofences`)).body.geofences.length).toBe(0);

  // The Geofences tab deletes too, after a confirmation.
  await page.getByRole('tab', { name: 'Geofences', exact: true }).click();
  page.once('dialog', (dlg) => dlg.accept());
  await page.getByTestId('feature-list').getByRole('button', { name: 'Delete Start buoy' }).click();
  await expect(page.getByTestId('feature-list')).toContainText('None yet.');
  expect((await c.get(`/api/events/${ev.id}/map-features`)).body.features).toEqual([]);
  await destroyAll(c);
});

test('installable app: service worker controls the page and precaches the offline page', async ({ page }) => {
  const origin = 'http://conspectus.localhost:3000'; // secure context by name (service workers need one)
  await page.goto(`${origin}/`);
  // Browser globals are reached through globalThis: this file is type-checked without DOM types.
  expect(await page.evaluate(() => { const g = globalThis as any; return g.isSecureContext && 'serviceWorker' in g.navigator; })).toBe(true);
  const scope = await page.evaluate(async () => (await (globalThis as any).navigator.serviceWorker.ready).scope);
  expect(scope).toBe(`${origin}/`);
  const manifest: any = await page.evaluate(async () => (await fetch('/manifest.webmanifest')).json());
  expect(manifest.display).toBe('standalone');
  await page.reload();
  expect(await page.evaluate(() => !!(globalThis as any).navigator.serviceWorker.controller)).toBe(true);
  // The offline fallback is cached at install; API responses are never cached.
  const cached = await page.evaluate(async () => {
    const caches = (globalThis as any).caches;
    const paths: string[] = [];
    for (const k of await caches.keys()) for (const r of await (await caches.open(k)).keys()) paths.push(new URL(r.url).pathname);
    return { offline: !!(await caches.match('/offline.html')), api: paths.filter((p) => p.startsWith('/api/')) };
  });
  expect(cached).toEqual({ offline: true, api: [] });
  // Playwright's offline emulation does not reach service-worker fetches, so the fallback page itself is checked directly.
  await page.goto(`${origin}/offline.html`);
  await expect(page.getByRole('heading', { name: "You're offline" })).toBeVisible();
});
