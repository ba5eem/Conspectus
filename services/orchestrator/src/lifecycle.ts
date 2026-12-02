import type { Sql } from 'postgres';
import { receiptKey, signReceipt } from '#shared/receipt.ts';
import type { Redis } from 'ioredis';
import { randomToken, encrypt, decrypt } from '#shared/crypto.ts';
import { eventResourceNames } from '#shared/names.ts';
import type { Config } from '#shared/config.ts';
import { lifecycleOps, provisionSeconds, teardownSeconds, ticks } from './metrics.ts';
import type { EventInfra } from './infra.ts';

const MAX_PROVISION_ATTEMPTS = 3;
const LEASE = "interval '3 minutes'";
/** Stable across a container restart (same hostname), so a crashed run's leases can be released at start. */
export const RUNNER_ID = (process.env.HOSTNAME ?? 'orchestrator').replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 64) || 'orchestrator';

export class Lifecycle {
  sql: Sql;
  redis: Redis;
  infra: EventInfra;
  cfg: Config;
  log: (msg: string) => void;
  private running = false;
  private again = false;
  private ticks = 0;

  constructor(sql: Sql, redis: Redis, infra: EventInfra, cfg: Config, log: (msg: string) => void) {
    this.sql = sql; this.redis = redis; this.infra = infra; this.cfg = cfg; this.log = log;
  }

  /**
   * Crash recovery (S20): leases held by this runner's previous process can't be in progress any more,
   * so release them now; provisioning and destruction are idempotent and simply run again.
   */
  async releaseOwnLeases(): Promise<number> {
    const rows = await this.sql`UPDATE events SET lease_until = NULL
      WHERE lease_owner = ${RUNNER_ID} AND lease_until IS NOT NULL AND state IN ('provisioning','destroying') RETURNING id, slug, state`;
    for (const r of rows) this.log(`recovery: released interrupted ${r.state} lease for ${r.slug}`);
    if (rows.length) await this.audit('orchestrator.recovered_leases', null, { events: rows.map((r) => r.id) });
    return rows.length;
  }

  /** Run a tick now, coalescing concurrent requests. */
  kick(): void {
    if (this.running) { this.again = true; return; }
    this.running = true;
    this.tick().catch((e) => { ticks.inc(); this.log(`tick failed: ${(e as Error).message}`); }).finally(() => {
      this.running = false;
      if (this.again) { this.again = false; this.kick(); }
    });
  }

  async tick(): Promise<void> {
    await this.timeTransitions();
    // Drain claimable work.
    for (let i = 0; i < 10; i++) {
      const job = await this.claim();
      if (!job) break;
      if (job.state === 'provisioning') await this.provision(job);
      else await this.destroy(job);
    }
    if (this.ticks++ % 15 === 0) await this.reconcile();
  }

  private async audit(action: string, eventId: string | null, detail: object = {}) {
    await this.sql`INSERT INTO audit_log (actor, action, event_id, detail) VALUES ('orchestrator', ${action}, ${eventId}, ${this.sql.json(detail as any)})`;
  }

  /** Persistent, time-driven state transitions (no in-memory timers). */
  async timeTransitions(): Promise<void> {
    const s = this.sql;
    await s`UPDATE events SET state = 'destroying', state_changed_at = now(), lease_until = NULL, attempts = 0
      WHERE (state IN ('preflight','active','post_event') AND (expires_at <= now() OR destroy_requested_at IS NOT NULL))
         OR (state IN ('scheduled','draft','failed') AND (destroy_requested_at IS NOT NULL OR expires_at <= now()))`;
    await s`UPDATE events SET state = 'post_event', state_changed_at = now() WHERE state IN ('preflight','active') AND ends_at <= now()`;
    await s`UPDATE events SET state = 'active', state_changed_at = now() WHERE state = 'preflight' AND starts_at <= now()`;
    await s`UPDATE events SET state = 'provisioning', state_changed_at = now(), lease_until = NULL, attempts = 0
      WHERE state = 'scheduled' AND provision_at <= now() AND destroy_requested_at IS NULL`;
  }

  /** Claim one provisioning/destroying event whose lease is free (survives crashes and duplicate runners). */
  async claim(): Promise<any | null> {
    const [row] = await this.sql.unsafe(`
      UPDATE events SET lease_until = now() + ${LEASE}, attempts = attempts + 1, lease_owner = '${RUNNER_ID}'
      WHERE id = (
        SELECT id FROM events
        WHERE state IN ('provisioning','destroying') AND (lease_until IS NULL OR lease_until < now())
        ORDER BY state_changed_at LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING *`);
    return row ?? null;
  }

  async provision(ev: any): Promise<void> {
    const started = Date.now();
    try {
      let password: string;
      if (ev.db_password_enc) password = decrypt(this.cfg.masterKey, ev.db_password_enc);
      else {
        // Persist before creating anything so retries reuse the same credentials as the volume.
        password = randomToken(24);
        await this.sql`UPDATE events SET db_password_enc = ${encrypt(this.cfg.masterKey, password)} WHERE id = ${ev.id} AND state = 'provisioning'`;
      }
      const names = eventResourceNames(ev.short_id);
      const phases: Record<string, number> = { credentials: Date.now() - started };
      const resources = await this.infra.provision({
        eventId: ev.id, names, dbPassword: password, dbImage: this.cfg.eventDbImage, workerImage: this.cfg.eventWorkerImage,
      }, phases);
      const ms = Date.now() - started;
      const done = await this.sql`
        UPDATE events SET
          state = CASE WHEN now() >= ends_at THEN 'post_event' WHEN now() >= starts_at THEN 'active' ELSE 'preflight' END,
          state_changed_at = now(), provisioned_at = COALESCE(provisioned_at, now()), provision_ms = ${ms},
          lease_until = NULL, last_error = NULL, resources = ${this.sql.json(resources)}
        WHERE id = ${ev.id} AND state = 'provisioning' RETURNING state`;
      if (done.length) {
        provisionSeconds.observe({}, ms / 1000);
        lifecycleOps.inc({ operation: 'provision', outcome: 'success' });
        this.log(`provisioned ${ev.slug} (${ev.short_id}) in ${ms} ms ${JSON.stringify(phases)}`);
        await this.audit('event.provisioned', ev.id, { ms, phases, resources });
      }
    } catch (e) {
      const msg = (e as Error).message;
      lifecycleOps.inc({ operation: 'provision', outcome: 'failure' });
      this.log(`provisioning ${ev.slug} failed (attempt ${ev.attempts}): ${msg}`);
      if (ev.attempts >= MAX_PROVISION_ATTEMPTS) {
        await this.sql`UPDATE events SET state = 'failed', state_changed_at = now(), lease_until = NULL, last_error = ${msg}
          WHERE id = ${ev.id} AND state = 'provisioning'`;
        await this.audit('event.provision_failed', ev.id, { error: msg });
        // Partial resources of failed events are removed by reconcile().
      } else {
        await this.sql`UPDATE events SET lease_until = now() + interval '5 seconds', last_error = ${msg} WHERE id = ${ev.id}`;
      }
    }
  }

  async destroy(ev: any): Promise<void> {
    const started = Date.now();
    const startedAt = new Date().toISOString();
    try {
      const steps = await this.infra.destroy(ev.short_id);
      // Remove cached/queued event data from Redis.
      let redisKeys = 0;
      let cursor = '0';
      do {
        const [next, keys] = await this.redis.scan(cursor, 'MATCH', `ev:${ev.id}:*`, 'COUNT', 200);
        cursor = next;
        if (keys.length) redisKeys += await this.redis.del(...keys);
      } while (cursor !== '0');
      steps.push({ step: 'purge cached event data (Redis)', resource: `ev:${ev.id}:*`, ok: true, verified: true, at: new Date().toISOString(), detail: `${redisKeys} keys` });
      const allVerified = steps.every((s) => s.verified);
      if (!allVerified) throw new Error(`unverified removals: ${steps.filter((s) => !s.verified).map((s) => s.resource).join(', ')}`);

      const ms = Date.now() - started;
      const unsigned = {
        receiptVersion: 2,
        eventId: ev.id, slug: ev.slug, name: ev.name,
        trigger: ev.destroy_requested_at ? 'owner_request' : 'automatic_expiry',
        wasProvisioned: ev.provisioned_at !== null,
        startedAt, completedAt: new Date().toISOString(), durationMs: ms,
        steps: [
          { step: 'revoke event access and device credentials (ingestion and dashboard closed)', resource: ev.slug, ok: true, verified: true, at: startedAt },
          ...steps,
          { step: 'erase event database credentials from control plane', resource: 'events.db_password_enc', ok: true, verified: true, at: new Date().toISOString() },
        ],
        retained: [
          'Event metadata: name, slug, owner, schedule, lifecycle timestamps (account history and capacity accounting)',
          'This deletion receipt and audit log entries (no research payloads)',
        ],
        notes: [
          'Exports are generated on demand and never stored server-side, so none needed deletion.',
          'No backups or snapshots of event databases are configured, so none exist to delete.',
          'Docker volume removal deletes the files; it is not a forensic or cryptographic wipe of the underlying disk.',
          'Container logs for event services were removed with the containers; research payloads are never written to logs.',
        ],
        verification: 'Verify the signature with the public key at /api/receipts/public-key (docs/deletion-receipts.md).',
      };
      // Signed (S20) so the owner can verify it independently of the platform database.
      const receipt = signReceipt(unsigned, receiptKey(this.cfg.masterKey));
      await this.sql.begin(async (tx) => {
        await tx`INSERT INTO deletion_receipts (event_id, owner_id, receipt) VALUES (${ev.id}, ${ev.owner_id}, ${tx.json(receipt as any)})
          ON CONFLICT (event_id) DO UPDATE SET receipt = EXCLUDED.receipt, issued_at = now()`;
        await tx`UPDATE events SET state = 'destroyed', state_changed_at = now(), destroyed_at = now(), teardown_ms = ${ms},
          lease_until = NULL, db_password_enc = NULL, last_error = NULL WHERE id = ${ev.id} AND state = 'destroying'`;
      });
      teardownSeconds.observe({}, ms / 1000);
      lifecycleOps.inc({ operation: 'destroy', outcome: 'success' });
      this.log(`destroyed ${ev.slug} (${ev.short_id}) in ${ms} ms`);
      await this.audit('event.destroyed', ev.id, { ms, trigger: receipt.trigger });
    } catch (e) {
      const msg = (e as Error).message;
      lifecycleOps.inc({ operation: 'destroy', outcome: 'failure' });
      this.log(`destroy ${ev.slug} failed (attempt ${ev.attempts}): ${msg}`);
      await this.sql`UPDATE events SET lease_until = now() + interval '5 seconds', last_error = ${msg} WHERE id = ${ev.id}`;
    }
  }

  /** Removes orphaned labelled resources and repairs live events whose containers vanished. */
  async reconcile(): Promise<void> {
    const found = await this.infra.listEventResources();
    if (found.size) {
      const ids = [...found.keys()].filter((id) => /^[0-9a-f-]{36}$/.test(id));
      const rows = ids.length ? await this.sql`SELECT id, short_id, state FROM events WHERE id IN ${this.sql(ids)}` : [];
      const byId = new Map(rows.map((r) => [r.id, r]));
      for (const [id, res] of found) {
        const ev = byId.get(id);
        if (ev && !['destroyed', 'failed', 'scheduled', 'draft'].includes(ev.state)) continue;
        lifecycleOps.inc({ operation: 'reconcile_orphan_removal', outcome: 'success' });
        this.log(`reconcile: removing orphaned resources of event ${id} (${ev?.state ?? 'unknown'})`);
        if (ev) await this.infra.destroy(ev.short_id);
        else {
          for (const c of res.containers) await this.infra.docker.getContainer(c).remove({ force: true }).catch(() => {});
          for (const v of res.volumes) await this.infra.docker.getVolume(v).remove().catch(() => {});
          for (const n of res.networks) await this.infra.docker.getNetwork(n).remove().catch(() => {});
        }
        await this.audit('reconcile.orphan_removed', ev ? id : null, { id, ...res });
      }
    }
    // Live events: re-attach API (it may have been recreated) and re-provision missing containers.
    const live = await this.sql`SELECT id, short_id, slug FROM events WHERE state IN ('preflight','active','post_event') AND destroy_requested_at IS NULL`;
    for (const ev of live) {
      const names = eventResourceNames(ev.short_id);
      const ok = (await this.infra.containerRunning(names.db)) && (await this.infra.containerRunning(names.worker));
      if (!ok) {
        lifecycleOps.inc({ operation: 'reconcile_reprovision', outcome: 'success' });
        this.log(`reconcile: event ${ev.slug} is missing containers; re-provisioning`);
        await this.sql`UPDATE events SET state = 'provisioning', state_changed_at = now(), lease_until = NULL, attempts = 0
          WHERE id = ${ev.id} AND state IN ('preflight','active','post_event')`;
        continue;
      }
      await this.infra.attachApi(names).catch((e) => this.log(`reconcile: attach api failed: ${(e as Error).message}`));
    }
  }
}
