import postgres, { type Sql } from 'postgres';
import { decrypt } from '#shared/crypto.ts';
import { eventResourceNames } from '#shared/names.ts';
import { LIVE_STATES, type EventState } from '#shared/lifecycle.ts';
import { HttpError } from './context.ts';

export type PoolKind = 'ingest' | 'read';

const POOL_SIZE: Record<PoolKind, number> = { ingest: 3, read: 4 };
/** A probe through the pool slower than this is logged; slower than `recycleAfterMs` (while a fresh connection works) recycles the pool. */
const PROBE_WARN_MS = 5_000;
const RECYCLE_AFTER_MS: Record<PoolKind, number> = { ingest: 30_000, read: 300_000 };
const WATCH_EVERY_MS = 15_000;

interface PoolEntry { sql: Sql; kind: PoolKind; eventId: string; host: string; password: string; lastUsed: number; probeStarted: number | null }

/**
 * Two small connection pools per live event, using that event's own credentials (S27 follow-up, ADR 0034):
 *   ingest: device-facing paths (REST, WebSocket, MQTT, LoRaWAN, simulator, demo feed);
 *   read:   dashboards, Playback, analytics requests, exports, live snapshots.
 * Before, one 4-connection pool served both, and researchers opening Playback on a large event (multi-second
 * scans) left ingestion waiting for a connection until requests timed out.
 *
 * A watchdog probes each recently used pool. A pool that can't run SELECT 1 for `RECYCLE_AFTER_MS` while a fresh
 * connection to the same database works is wedged (for example a silently dead TCP connection): it is logged,
 * counted and recycled, so pending queries fail fast and the next request gets a new pool.
 */
export class EventDbs {
  masterKey: Buffer;
  pools = new Map<string, PoolEntry>();
  stats = { recycled: 0, slowProbes: 0 };
  log: (level: 'warn' | 'error', obj: Record<string, unknown>, msg: string) => void = () => {};
  private timer: NodeJS.Timeout | null = null;
  constructor(masterKey: Buffer) {
    this.masterKey = masterKey;
  }

  get(ev: { id: string; short_id: string; state: EventState; db_password_enc: string | null } | Record<string, any>, kind: PoolKind = 'read'): Sql {
    if (!LIVE_STATES.includes(ev.state) || !ev.db_password_enc) {
      void this.drop(ev.id);
      throw new HttpError(409, 'event_not_live', `event is ${ev.state}; its environment is not available`);
    }
    const key = `${ev.id}:${kind}`;
    let entry = this.pools.get(key);
    if (!entry) {
      const host = eventResourceNames(ev.short_id).db;
      const password = decrypt(this.masterKey, ev.db_password_enc);
      const sql = postgres({
        host, port: 5432, user: 'event', database: 'event', password,
        // keep_alive: TCP keepalive after 15 s idle (with the API container's keepalive sysctls a dead peer is
        // detected in about a minute instead of ~11, the stall seen once in S27).
        max: POOL_SIZE[kind], idle_timeout: 30, connect_timeout: 5, keep_alive: 15, onnotice: () => {},
        connection: { application_name: `conspectus-api-${kind}` },
      });
      entry = { sql, kind, eventId: ev.id, host, password, lastUsed: Date.now(), probeStarted: null };
      this.pools.set(key, entry);
      this.watch();
    }
    entry.lastUsed = Date.now();
    return entry.sql;
  }

  private watch(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.probeAll(); }, WATCH_EVERY_MS);
    this.timer.unref();
  }

  private async probeAll(): Promise<void> {
    const now = Date.now();
    for (const [key, e] of this.pools) {
      if (now - e.lastUsed > 60_000) continue; // idle pools close their own connections
      if (e.probeStarted !== null) {
        const waited = now - e.probeStarted;
        if (waited > RECYCLE_AFTER_MS[e.kind] && (await this.freshConnectionWorks(e))) {
          this.stats.recycled++;
          this.log('error', { eventId: e.eventId, pool: e.kind, waitedMs: waited }, 'event database pool wedged: recycling it');
          this.pools.delete(key);
          await e.sql.end({ timeout: 1 }).catch(() => {});
        }
        continue;
      }
      e.probeStarted = now;
      e.sql`SELECT 1`.then(() => {
        const ms = Date.now() - e.probeStarted!;
        if (ms > PROBE_WARN_MS) { this.stats.slowProbes++; this.log('warn', { eventId: e.eventId, pool: e.kind, waitedMs: ms }, 'event database pool slow to serve a probe'); }
      }, () => { /* the pool's own errors surface on requests */ }).finally(() => { e.probeStarted = null; });
    }
  }

  private async freshConnectionWorks(e: PoolEntry): Promise<boolean> {
    const one = postgres({ host: e.host, port: 5432, user: 'event', database: 'event', password: e.password, max: 1, connect_timeout: 5, idle_timeout: 1, onnotice: () => {} });
    try {
      await Promise.race([one`SELECT 1`, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 5_000))]);
      return true;
    } catch {
      return false; // database itself unreachable: not a pool problem
    } finally {
      await one.end({ timeout: 1 }).catch(() => {});
    }
  }

  async drop(id: string): Promise<void> {
    for (const kind of ['ingest', 'read'] as const) {
      const e = this.pools.get(`${id}:${kind}`);
      if (!e) continue;
      this.pools.delete(`${id}:${kind}`);
      await e.sql.end({ timeout: 1 }).catch(() => {});
    }
  }

  async closeAll(): Promise<void> {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    await Promise.all([...new Set([...this.pools.values()].map((e) => e.eventId))].map((id) => this.drop(id)));
  }
}

