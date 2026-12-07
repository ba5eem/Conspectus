import { describe, expect, it } from 'vitest';
import { EventDbs } from '../../apps/api/src/eventdb.ts';

/** API-side event database pools and per-event state are released after expiry (#73). */
describe('EventDbs eviction', () => {
  const fakePool = () => { const p: any = () => Promise.resolve([]); p.ended = false; p.end = async () => { p.ended = true; }; return p; };
  const add = (dbs: EventDbs, id: string) => {
    for (const kind of ['ingest', 'read'] as const) dbs.pools.set(`${id}:${kind}`, { sql: fakePool(), kind, eventId: id, host: 'h', password: 'p', lastUsed: Date.now(), probeStarted: null });
  };

  it('evicts pools of destroyed, post-live and unknown events; keeps live ones; notifies listeners', async () => {
    const dbs = new EventDbs(Buffer.alloc(32));
    for (const id of ['live', 'expired', 'missing', 'destroying']) add(dbs, id);
    const states = new Map<string, any>([['live', 'active'], ['expired', 'destroyed'], ['destroying', 'destroying']]);
    dbs.stateOf = async (ids) => new Map(ids.filter((i) => states.has(i)).map((i) => [i, states.get(i)]));
    const forgotten: string[] = [];
    dbs.onEvict((id) => forgotten.push(id));
    const liveIngest = dbs.pools.get('live:ingest')!.sql as any;
    const expiredRead = dbs.pools.get('expired:read')!.sql as any;
    const gone = await dbs.reap();
    expect(gone.sort()).toEqual(['destroying', 'expired', 'missing']);
    expect([...dbs.pools.keys()].sort()).toEqual(['live:ingest', 'live:read']);
    expect(liveIngest.ended).toBe(false);
    expect(expiredRead.ended).toBe(true);
    expect(forgotten.sort()).toEqual(['destroying', 'expired', 'missing']);
    expect(dbs.stats.evicted).toBe(3);
  });

  it('repeated lifecycle transitions reclaim everything and repeated reaps are no-ops', async () => {
    const dbs = new EventDbs(Buffer.alloc(32));
    const states = new Map<string, any>();
    dbs.stateOf = async (ids) => new Map(ids.filter((i) => states.has(i)).map((i) => [i, states.get(i)]));
    for (let round = 0; round < 5; round++) {
      add(dbs, `e${round}`); states.set(`e${round}`, 'active');
      expect(await dbs.reap()).toEqual([]);
      states.set(`e${round}`, 'destroyed');
      expect(await dbs.reap()).toEqual([`e${round}`]);
    }
    expect(dbs.pools.size).toBe(0);
    expect(await dbs.reap()).toEqual([]);
    expect(dbs.stats.evicted).toBe(5);
  });
});
