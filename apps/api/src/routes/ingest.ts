import type { FastifyInstance } from 'fastify';
import { HttpError, type Ctx } from '../context.ts';
import { diagnoseToken, noteConnection } from './onboarding.ts';
import { MAX_BATCH, authenticateDevice, ingestMessages, resolveLiveEvent, unpackMessages } from '../ingest-core.ts';

export { MAX_BATCH };

/**
 * REST ingestion (ADR 0003). A 200 response means every message marked "accepted" has been
 * committed to the event database. Idempotent on (device, message_id).
 */
export function registerIngest(app: FastifyInstance, ctx: Ctx): void {
  app.post('/api/v1/ingest/:slug/telemetry', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const ev = await resolveLiveEvent(ctx, slug, req.ip);

    const auth = req.headers.authorization ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!token) { await noteConnection(ctx, ev.id, null, 'rest', 'missing_token'); throw new HttpError(401, 'unauthorized', 'missing device bearer token'); }

    const messages = unpackMessages(req.body);
    if (messages.length === 0) throw new HttpError(400, 'empty_batch', 'send a message object, an array, or {"messages": [...]}');
    if (messages.length > MAX_BATCH) throw new HttpError(413, 'batch_too_large', `at most ${MAX_BATCH} messages per request`);

    const db = ctx.eventDbs.get(ev, 'ingest');
    const device = await authenticateDevice(db, token);
    if (!device) {
      const why = await diagnoseToken(db, token);
      await noteConnection(ctx, ev.id, why.deviceKey, 'rest', why.reason);
      throw new HttpError(401, 'unauthorized', 'invalid or revoked device token');
    }
    await noteConnection(ctx, ev.id, device.device_key, 'rest');

    reply.code(200);
    return ingestMessages(ev, db, device, messages);
  });
}
