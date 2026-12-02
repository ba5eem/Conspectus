/**
 * Browser map performance with 100 live devices (S27 follow-up, ADR 0034). Opt-in:
 *   docker compose --profile e2e run --rm -e PERF=1 -e PERF_SETUP=/bench/<run>/setup.json \
 *     -v "$PWD/artifacts/bench:/bench" e2e npx playwright test map-perf
 * PERF_SETUP is a bench setup file (scripts/bench.sh or `driver.ts fill`) for a live event with 100 devices.
 * Headless Chromium renders WebGL in software (SwiftShader) inside the container: absolute frame rates are a
 * pessimistic floor, not what a laptop GPU shows. Long tasks and heap growth are comparable across runs.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { API, ingest, login } from '../helpers.ts';

test.skip(!process.env.PERF, 'map performance runs only with PERF=1');

test('map with 100 live devices: frame rate, long tasks, heap', async ({ page, context }) => {
  test.setTimeout(420_000);
  const setup = JSON.parse(readFileSync(process.env.PERF_SETUP!, 'utf8'));
  const ev = setup.events[0];
  const cookie = await login('bench@example.test');
  const [name, value] = cookie.split('=');
  await context.addCookies([{ name, value, url: API }]);

  // In-page probes: every animation frame's time, long tasks (>50 ms main-thread blocks), live snapshots.
  await page.addInitScript(() => {
    const w = globalThis as any;
    w.__perf = { frames: [] as number[], long: [] as { t: number; d: number }[], snapshots: 0 };
    const tick = (t: number) => { w.__perf.frames.push(t); w.requestAnimationFrame(tick); };
    w.requestAnimationFrame(tick);
    new w.PerformanceObserver((l: any) => { for (const e of l.getEntries()) w.__perf.long.push({ t: e.startTime, d: e.duration }); }).observe({ type: 'longtask', buffered: true });
    const WS = w.WebSocket;
    w.WebSocket = class extends WS { constructor(u: any, p?: any) { super(u, p); (this as any).addEventListener('message', () => { w.__perf.snapshots++; }); } };
  });

  // PERF_OFFLINE=1: block basemap and terrain hosts so the map uses its offline grid. That isolates the cost of
  // Conspectus' own layers and UI from software-rendered tile decoding (which dominates in a headless container).
  const offline = !!process.env.PERF_OFFLINE;
  if (offline) await page.route(/openfreemap\.org|elevation-tiles|amazonaws\.com/, (r) => r.abort());
  const t0 = Date.now();
  await page.goto(`/app/events/${ev.id}`);
  await expect(page.locator('.maplibregl-canvas')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('live-status')).toHaveAttribute('data-mode', 'live', { timeout: 60_000 });
  const openMs = Date.now() - t0;

  const mark = () => page.evaluate(() => ({ now: performance.now(), heap: (performance as any).memory?.usedJSHeapSize ?? null, snapshots: (globalThis as any).__perf.snapshots }));
  const window_ = async (from: { now: number }, to: { now: number }) => page.evaluate(([a, b]) => {
    const p = (globalThis as any).__perf;
    const f = p.frames.filter((t: number) => t >= a && t <= b);
    const gaps = f.slice(1).map((t: number, i: number) => t - f[i]).sort((x: number, y: number) => x - y);
    const q = (x: number) => gaps.length ? Math.round(gaps[Math.min(gaps.length - 1, Math.floor(x * gaps.length))] * 10) / 10 : null;
    const lt = p.long.filter((e: any) => e.t >= a && e.t <= b);
    return {
      seconds: Math.round((b - a) / 100) / 10, fps: Math.round((f.length / ((b - a) / 1000)) * 10) / 10,
      frameMs: { p50: q(0.5), p95: q(0.95), p99: q(0.99), max: gaps.length ? Math.round(gaps[gaps.length - 1]) : null },
      longTasks: { count: lt.length, totalMs: Math.round(lt.reduce((s: number, e: any) => s + e.d, 0)), maxMs: Math.round(Math.max(0, ...lt.map((e: any) => e.d))) },
    };
  }, [from.now, to.now]);

  let seq = 0;
  const send = (i: number) => {
    const d = ev.devices[i % ev.devices.length];
    const t = Date.now();
    return ingest(ev.slug, d.token, { messages: [{ message_id: `perf-${seq++}-${t}`, timestamp: new Date(t).toISOString(), lat: 10.3 + 0.002 * Math.sin(t / 6e4 + i), lon: 123.9 + 0.002 * Math.cos(t / 6e4 + i) + i * 4e-4, temp: 24, bat: 60 }] }).catch(() => null);
  };
  // Free tier: every device once per 10 s, spread evenly (10 requests per second).
  const steady = async (seconds: number) => {
    const end = Date.now() + seconds * 1000;
    for (let i = 0; Date.now() < end; i++) { const t = Date.now(); void send(i); await page.waitForTimeout(Math.max(0, 100 - (Date.now() - t))); }
  };

  const box = (await page.locator('[data-testid="map"]').boundingBox())!;
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const panZoom = async () => {
    for (let k = 0; k < 6; k++) {
      await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.move(cx + 200, cy + 80, { steps: 20 }); await page.mouse.up();
      await page.mouse.wheel(0, k % 2 ? 400 : -400); await page.waitForTimeout(800);
    }
  };
  const m0 = await mark();
  await page.waitForTimeout(20_000);                 // idle: map shown, no new data
  const mIdle = await mark();
  await panZoom();                                   // pan and zoom with no updates: rendering baseline
  await page.waitForTimeout(2000);
  const m1 = await mark();
  await steady(60);                                  // live updates at the free-tier rate
  const m2 = await mark();
  await Promise.all(ev.devices.map((_: any, i: number) => send(i))); // all 100 devices at once (worst case)
  await page.waitForTimeout(10_000);
  const m3 = await mark();
  const pan = steady(15);                            // pan and zoom while updates continue
  await panZoom();
  await pan;
  const m4 = await mark();

  const result = {
    environment: 'headless Chromium in the e2e container, software WebGL (SwiftShader); local Mac, not a user device',
    basemap: offline ? 'offline grid (tile hosts blocked)' : 'OpenFreeMap', devices: ev.devices.length, openToLiveMs: openMs,
    idle: await window_(m0, mIdle), panZoomNoUpdates: await window_(mIdle, m1), live: await window_(m1, m2), allAtOnce: await window_(m2, m3), panZoomWhileLive: await window_(m3, m4),
    snapshotsReceived: m4.snapshots - m1.snapshots,
    heapMiB: { start: m0.heap && Math.round(m0.heap / 1048576), end: m4.heap && Math.round(m4.heap / 1048576) },
  };
  console.log(JSON.stringify(result, null, 1));
  writeFileSync(`${process.env.PERF_OUT ?? '/tmp'}/map-perf${offline ? '-offline' : ''}.json`, JSON.stringify(result, null, 1));
  expect(result.live.fps).toBeGreaterThan(0);
});
