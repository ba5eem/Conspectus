import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  client, destroyAll, docker, dockerExec, ingest, login, resourceNamesFor, uniq, waitForState, type Client,
} from '../helpers.ts';

/** Two concurrent events owned by different researchers must not see each other in any layer. */
describe('cross-event isolation', () => {
  let alice: Client;
  let bob: Client;
  let a: any;
  let b: any;
  let tokenA = '';
  let tokenB = '';

  const create = async (c: Client, slug: string) => {
    const r = await c.post('/api/events', { name: slug, slug, startsAt: new Date(Date.now() + 2000), endsAt: new Date(Date.now() + 3600_000), preflightSeconds: 600 });
    expect(r.status).toBe(201);
    return r.body.event;
  };
  const setup = async (c: Client, ev: any) => {
    await c.put(`/api/events/${ev.id}/schema`, { fields: [{ name: 'v', type: 'number' }] });
    const d = await c.post(`/api/events/${ev.id}/devices`, { deviceId: 'shared-name' });
    return d.body.device.token as string;
  };

  beforeAll(async () => {
    alice = client(await login('alice@example.test'));
    bob = client(await login('bob@example.test'));
    await destroyAll(alice);
    await destroyAll(bob);
    a = await create(alice, uniq('iso-a'));
    b = await create(bob, uniq('iso-b'));
    a = await waitForState(alice, a.id, ['preflight', 'active']);
    b = await waitForState(bob, b.id, ['preflight', 'active']);
    tokenA = await setup(alice, a);
    tokenB = await setup(bob, b);
  });
  afterAll(async () => {
    await destroyAll(alice);
    await destroyAll(bob);
  });

  it('API: another researcher cannot read, export, modify or destroy the event', async () => {
    for (const p of ['', '/state', '/devices', '/schema', '/alerts', '/telemetry', '/export.jsonl', '/export.csv']) {
      expect((await bob.get(`/api/events/${a.id}${p}`)).status, p).toBe(404);
    }
    expect((await bob.post(`/api/events/${a.id}/devices`, { deviceId: 'x' })).status).toBe(404);
    expect((await bob.put(`/api/events/${a.id}/schema`, { fields: [] })).status).toBe(404);
    expect((await bob.post(`/api/events/${a.id}/destroy`, { confirmSlug: a.slug })).status).toBe(404);
    expect((await bob.get('/api/events')).body.events.map((e: any) => e.id)).not.toContain(a.id);
  });

  it('Ingestion: a device token only works for its own event', async () => {
    const m = { message_id: 'iso-1', timestamp: new Date(Date.now() - 60_000).toISOString(), v: 1 };
    expect((await ingest(b.slug, tokenA, m)).status).toBe(401);
    expect((await ingest(a.slug, tokenB, m)).status).toBe(401);
    expect((await ingest(a.slug, tokenA, m)).body.accepted).toBe(1);
    // Same device name and message id in B are independent records.
    expect((await ingest(b.slug, tokenB, m)).body.accepted).toBe(1);
    const sa = await alice.get(`/api/events/${a.id}/telemetry`);
    const sb = await bob.get(`/api/events/${b.id}/telemetry`);
    expect(sa.body.messages).toHaveLength(1);
    expect(sb.body.messages).toHaveLength(1);
  });

  it('Docker: separate DB containers, volumes and internal networks; no cross-network reachability', async () => {
    const na = await resourceNamesFor(a.id);
    const nb = await resourceNamesFor(b.id);
    expect(na.prefix).not.toBe(nb.prefix);
    const dbA = await docker.getContainer(na.db).inspect();
    const dbB = await docker.getContainer(nb.db).inspect();
    expect(Object.keys(dbA.NetworkSettings.Networks)).toEqual([na.network]);
    expect(Object.keys(dbB.NetworkSettings.Networks)).toEqual([nb.network]);
    expect(dbA.Mounts.map((m) => m.Name)).toEqual([na.volume]);
    expect(dbB.Mounts.map((m) => m.Name)).toEqual([nb.volume]);
    const pwA = dbA.Config.Env.find((e) => e.startsWith('POSTGRES_PASSWORD='));
    const pwB = dbB.Config.Env.find((e) => e.startsWith('POSTGRES_PASSWORD='));
    expect(pwA).not.toBe(pwB);
    expect((await docker.getNetwork(na.network).inspect()).Internal).toBe(true);

    // From inside event A's worker: B's database must be unreachable; A's must be reachable.
    const probe = (host: string) => [
      'node', '-e',
      `require('net').connect(5432, '${host}').on('connect', () => { console.log('CONNECTED'); process.exit(0) })` +
      `.on('error', e => { console.log('BLOCKED ' + e.code); process.exit(3) }); setTimeout(() => { console.log('BLOCKED TIMEOUT'); process.exit(3) }, 4000)`,
    ];
    const cross = await dockerExec(na.worker, probe(nb.db));
    expect(cross.output).toContain('BLOCKED');
    expect(cross.exitCode).toBe(3);
    const own = await dockerExec(na.worker, probe(na.db));
    expect(own.output).toContain('CONNECTED');
    // Event networks are internal: no egress to the internet or the control plane.
    const control = await dockerExec(na.worker, probe('postgres'));
    expect(control.output).toContain('BLOCKED');
  });

  it('Teardown of one event does not affect the other', async () => {
    const nb = await resourceNamesFor(b.id);
    await alice.post(`/api/events/${a.id}/destroy`, { confirmSlug: a.slug });
    await waitForState(alice, a.id, ['destroyed'], 60_000);
    expect((await docker.getContainer(nb.db).inspect()).State.Running).toBe(true);
    const m = { message_id: 'iso-2', timestamp: new Date().toISOString(), v: 2 };
    expect((await ingest(b.slug, tokenB, m)).body.accepted).toBe(1);
  });
});
