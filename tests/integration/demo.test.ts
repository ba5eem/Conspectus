import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API, client, login, waitFor, type Client } from '../helpers.ts';

/** Public live demo (ADR 0021): shared synthetic stacks on the genuine pipeline, read-only, outside researcher capacity. */
const ADMIN = (process.env.PLATFORM_ADMIN_EMAILS ?? 'platform-admin@example.test').split(',')[0].trim();
const anon = async (p: string) => { const r = await fetch(`${API}${p}`); return { status: r.status, body: (await r.json().catch(() => ({}))) as any }; };

describe('public live demo', () => {
  let admin: Client;
  beforeAll(async () => { admin = client(await login(ADMIN)); });
  afterAll(async () => {
    await admin.put('/api/admin/settings', { demo: { enabled: false, scenarios: ['drones'] }, maxConcurrentEvents: null });
    // Disabling destroys the demo stack.
    await waitFor(async () => (await admin.get('/api/admin/overview')).body.events.filter((e: any) => e.slug.startsWith('demo-') && !['destroyed'].includes(e.state)).length === 0 ? true : null, 120_000, 2000, 'demo stack destroyed');
  }, 150_000);

  it('is offline until the operator enables it', async () => {
    await admin.put('/api/admin/settings', { demo: { enabled: false, scenarios: ['drones'] } });
    const list = (await anon('/api/demo')).body;
    expect(list.enabled).toBe(false);
    expect(list.scenarios.map((s: any) => s.id)).toEqual(['drones', 'environment', 'robots', 'search-rescue']);
    expect((await anon('/api/demo/drones')).status).toBe(404);
  });

  it('runs a real isolated event fed through the ingestion pipeline, viewable anonymously', async () => {
    expect((await admin.put('/api/admin/settings', { demo: { enabled: true, scenarios: ['drones'] } })).status).toBe(200);
    expect((await admin.put('/api/admin/settings', { demo: { enabled: true, scenarios: ['unknown'] } })).status).toBe(400);
    const st = await waitFor(async () => {
      const s = await anon('/api/demo/drones/state');
      return s.status === 200 && s.body.devices.length === 5 && s.body.devices.every((d: any) => d.position) && s.body.counts.accepted >= 10 ? s.body : null;
    }, 170_000, 2000, 'demo telemetry');
    expect(st.devices[0]).toMatchObject({ deviceId: 'drone-1', position: { source: 'telemetry' } });
    expect(st.devices[0].values).toHaveProperty('battery');
    const meta = (await anon('/api/demo/drones')).body;
    expect(meta).toMatchObject({ status: 'live', scenario: { id: 'drones', title: 'Drone search exercise' } });
    expect(meta.geofences[0].name).toBe('No-fly zone');
    // Positions appear in tracks once the event worker has processed each message.
    const tracks = await waitFor(async () => {
      const t = (await anon('/api/demo/drones/tracks?minutes=30')).body;
      return t.devices?.length === 5 && t.devices.every((d: any) => d.points.length >= 2) ? t : null;
    }, 60_000, 1000, 'demo tracks');
    expect(tracks.devices).toHaveLength(5);
    const text = JSON.stringify([st, meta, tracks]);
    expect(text).not.toMatch(/cxd_|token|password/i);
    expect((await anon('/api/demo')).body.scenarios.find((s: any) => s.id === 'drones').status).toBe('live');
    // Read-only: no write routes exist for visitors.
    expect((await fetch(`${API}/api/demo/drones/state`, { method: 'POST' })).status).toBe(404);
    // The demo is an ordinary isolated event in the operator's view, owned by the system account.
    const o = (await admin.get('/api/admin/overview')).body;
    const ev = o.events.find((e: any) => e.slug.startsWith('demo-drones-') && e.live);
    expect(ev).toMatchObject({ owner: 'demo@conspectus.invalid', visibility: 'public' });
  }, 200_000);

  it('does not consume researcher capacity', async () => {
    await admin.put('/api/admin/settings', { maxConcurrentEvents: 1 });
    const owner = client(await login('demo-capacity@example.test'));
    const r = await owner.post('/api/events', { name: 'Research while demo runs', slug: `cap-demo-${Date.now().toString(36)}`, startsAt: new Date(Date.now() + 3600_000), endsAt: new Date(Date.now() + 7200_000), preflightSeconds: 600 });
    expect(r.status).toBe(201);
    await owner.post(`/api/events/${r.body.event.id}/destroy`, { confirmSlug: r.body.event.slug });
    await admin.put('/api/admin/settings', { maxConcurrentEvents: null });
  });

  it('the system demo account cannot be used to sign in', async () => {
    const u = (await admin.get('/api/admin/users?q=demo@conspectus')).body.users[0];
    expect(u.suspendedAt).toBeTruthy();
  });
});
