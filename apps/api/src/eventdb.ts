import postgres, { type Sql } from 'postgres';
import { decrypt } from '#shared/crypto.ts';
import { eventResourceNames } from '#shared/names.ts';
import { LIVE_STATES, type EventState } from '#shared/lifecycle.ts';
import { HttpError } from './context.ts';

/** One small connection pool per live event, using that event's own credentials. */
export class EventDbs {
  masterKey: Buffer;
  pools = new Map<string, Sql>();
  constructor(masterKey: Buffer) {
    this.masterKey = masterKey;
  }

  get(ev: { id: string; short_id: string; state: EventState; db_password_enc: string | null } | Record<string, any>): Sql {
    if (!LIVE_STATES.includes(ev.state) || !ev.db_password_enc) {
      void this.drop(ev.id);
      throw new HttpError(409, 'event_not_live', `event is ${ev.state}; its environment is not available`);
    }
    let pool = this.pools.get(ev.id);
    if (!pool) {
      const names = eventResourceNames(ev.short_id);
      pool = postgres({
        host: names.db, port: 5432, user: 'event', database: 'event',
        password: decrypt(this.masterKey, ev.db_password_enc),
        max: 4, idle_timeout: 30, connect_timeout: 5, onnotice: () => {},
      });
      this.pools.set(ev.id, pool);
    }
    return pool;
  }

  async drop(id: string): Promise<void> {
    const p = this.pools.get(id);
    if (!p) return;
    this.pools.delete(id);
    await p.end({ timeout: 1 }).catch(() => {});
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.pools.keys()].map((id) => this.drop(id)));
  }
}
