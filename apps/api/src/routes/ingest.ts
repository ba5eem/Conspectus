import type { FastifyInstance } from 'fastify';
import { sha256 } from '#shared/crypto.ts';
import { validateMessage } from '#shared/telemetry.ts';
import { LIVE_STATES } from '#shared/lifecycle.ts';
import { HttpError, type Ctx } from '../context.ts';
import { latestSchema } from './research.ts';

export const MAX_BATCH = 500;
const REJECTED_KEEP = 1000;

type Result = { message_id: string | null; status: 'accepted' | 'duplicate' | 'rejected'; errors?: string[] };

/**
 * REST ingestion (ADR 0003). A 200 response means every message marked "accepted" has been
 * committed to the event database. Idempotent on (device, message_id).
 */
export function registerIngest(app: FastifyInstance, ctx: Ctx): void {
  app.post('/api/v1/ingest/:slug/telemetry', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const [ev] = await ctx.sql`SELECT * FROM events WHERE slug = ${slug} AND state <> 'destroyed' ORDER BY created_at DESC LIMIT 1`;
    if (!ev) throw new HttpError(404, 'event_not_found');
    if (!LIVE_STATES.includes(ev.state)) throw new HttpError(409, 'event_not_accepting', `event is ${ev.state}`);

    const auth = req.headers.authorization ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!token) throw new HttpError(401, 'unauthorized', 'missing device bearer token');

    const body = req.body as unknown;
    const messages: unknown[] = Array.isArray(body) ? body
      : body && typeof body === 'object' && Array.isArray((body as any).messages) ? (body as any).messages
      : body && typeof body === 'object' ? [body] : [];
    if (messages.length === 0) throw new HttpError(400, 'empty_batch', 'send a message object, an array, or {"messages": [...]}');
    if (messages.length > MAX_BATCH) throw new HttpError(413, 'batch_too_large', `at most ${MAX_BATCH} messages per request`);

    const db = ctx.eventDbs.get(ev);
    const [device] = await db`SELECT id, device_key FROM devices WHERE token_hash = ${sha256(token)} AND revoked_at IS NULL`;
    if (!device) throw new HttpError(401, 'unauthorized', 'invalid or revoked device token');

    const schema = await latestSchema(db);
    const now = new Date();
    const results: Result[] = [];
    const toInsert: { idx: number; row: Record<string, unknown> }[] = [];
    const rejectedRows: { errors: string[]; payload: unknown }[] = [];

    messages.forEach((msg, idx) => {
      const v = validateMessage(schema?.definition ?? null, msg, now);
      const errors = [...v.errors];
      if (v.deviceKey !== undefined && v.deviceKey !== device.device_key) errors.push('device_id does not match the authenticated device');
      if (v.measuredAt) {
        if (v.measuredAt < ev.provision_at) errors.push('timestamp is before the event window (preflight start)');
        else if (v.measuredAt > ev.ends_at) errors.push('timestamp is after the event end');
      }
      if (errors.length) {
        results.push({ message_id: v.messageId ?? null, status: 'rejected', errors });
        rejectedRows.push({ errors, payload: msg });
        return;
      }
      results.push({ message_id: v.messageId!, status: 'accepted' });
      toInsert.push({
        idx,
        row: {
          device_id: device.id, message_id: v.messageId, measured_at: v.measuredAt!.toISOString(),
          schema_version: schema?.version ?? null, is_test: v.measuredAt! < ev.starts_at, payload: msg,
        },
      });
    });

    await db.begin(async (tx) => {
      if (toInsert.length) {
        const inserted = await tx`
          INSERT INTO telemetry_raw (device_id, message_id, measured_at, schema_version, is_test, payload)
          SELECT device_id, message_id, measured_at, schema_version, is_test, payload
          FROM jsonb_to_recordset(${tx.json(toInsert.map((t) => t.row) as any)})
            AS x(device_id uuid, message_id text, measured_at timestamptz, schema_version int, is_test boolean, payload jsonb)
          ON CONFLICT (device_id, message_id) DO NOTHING
          RETURNING message_id`;
        const fresh = new Set(inserted.map((r: any) => r.message_id));
        for (const t of toInsert) {
          const id = t.row.message_id as string;
          if (fresh.has(id)) fresh.delete(id); // first occurrence wins
          else results[t.idx] = { message_id: id, status: 'duplicate' };
        }
      }
      if (rejectedRows.length) {
        await tx`INSERT INTO telemetry_rejected (device_id, errors, payload)
          SELECT ${device.id}::uuid, errors, payload FROM jsonb_to_recordset(${tx.json(rejectedRows as any)}) AS x(errors jsonb, payload jsonb)`;
        await tx`DELETE FROM telemetry_rejected WHERE id <= (SELECT max(id) - ${REJECTED_KEEP} FROM telemetry_rejected)`;
      }
    });

    const count = (s: Result['status']) => results.filter((r) => r.status === s).length;
    reply.code(200);
    return { accepted: count('accepted'), duplicates: count('duplicate'), rejected: count('rejected'), results };
  });
}
