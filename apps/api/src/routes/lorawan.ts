import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { randomToken, sha256 } from '#shared/crypto.ts';
import { LORAWAN_DECODERS, LORAWAN_KINDS, fromChirpstack, fromTtn, type LorawanDecoder, type LorawanKind } from '#shared/lorawan.ts';
import { HttpError, parseBody, type Ctx } from '../context.ts';
import { loadEventFor, needFor, type Need } from '../access.ts';
import { deviceByDevEui, ingestMessages, resolveLiveEvent, storeRejected } from '../ingest-core.ts';
import { eventBaseUrl } from '../hosts.ts';
import { requireUser } from './auth.ts';

/**
 * LoRaWAN network-server integrations (ADR 0016). The Things Stack / ChirpStack call
 *   POST /api/v1/ingest/<slug>/lorawan/<ttn|chirpstack>   (or /api/v1/lorawan/<kind> on the event host)
 * with `Authorization: Bearer <integration token>`. Each uplink is matched to a device by DevEUI
 * and goes through the shared ingestion core; the 200 response means it is committed.
 */
const createSchema = z.object({
  kind: z.enum(LORAWAN_KINDS),
  name: z.string().trim().min(1).max(80),
  decoder: z.enum(LORAWAN_DECODERS).default('network'),
});
const MAX_REJECTED_BODY = 16_384;

export function registerLorawan(app: FastifyInstance, ctx: Ctx): void {
  /** Caller's role check (ADR 0017): reads need view, writes need edit unless stated. */
  async function scope(req: FastifyRequest, need: Need = 'edit') {
    const user = await requireUser(ctx, req);
    const { ev, role } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, need);
    return { user, ev, role, db: ctx.eventDbs.get(ev) };
  }
  const urls = (ev: any, kind: string) => ({
    webhookUrl: `${eventBaseUrl(ctx.cfg.publicBaseUrl, ev.slug)}/api/v1/lorawan/${kind}`,
    pathUrl: `${ctx.cfg.publicBaseUrl}/api/v1/ingest/${ev.slug}/lorawan/${kind}`,
  });
  const dto = (ev: any, r: any) => ({
    id: r.id, kind: r.kind, name: r.name, decoder: r.decoder, tokenPrefix: r.token_prefix, createdAt: r.created_at, revokedAt: r.revoked_at,
    lastSeenAt: r.last_seen_at, uplinks: Number(r.uplinks), accepted: Number(r.accepted), rejected: Number(r.rejected), ignored: Number(r.ignored), lastError: r.last_error,
    ...urls(ev, r.kind),
  });
  const newToken = () => `cxi_${randomToken(24)}`;

  app.get('/api/events/:id/integrations', async (req) => {
    const { ev, db } = await scope(req);
    const rows = await db`SELECT * FROM integrations ORDER BY created_at`;
    return { integrations: rows.map((r: any) => dto(ev, r)) };
  });

  app.post('/api/events/:id/integrations', async (req, reply) => {
    const { ev, db } = await scope(req);
    const b = parseBody(createSchema, req.body);
    const [{ n }] = await db`SELECT count(*)::int AS n FROM integrations WHERE revoked_at IS NULL`;
    if (n >= 10) throw new HttpError(409, 'too_many_integrations', 'at most 10 active integrations per event');
    const token = newToken();
    const [row] = await db`INSERT INTO integrations (kind, name, decoder, token_hash, token_prefix) VALUES (${b.kind}, ${b.name}, ${b.decoder}, ${sha256(token)}, ${token.slice(0, 10)}) RETURNING *`;
    reply.code(201);
    return { integration: dto(ev, row), token, note: 'Store this token now; it is shown only once.' };
  });

  for (const action of ['revoke', 'rotate'] as const) {
    app.post(`/api/events/:id/integrations/:iid/${action}`, async (req) => {
      const { ev, db } = await scope(req);
      const { iid } = req.params as { iid: string };
      if (!/^[0-9a-f-]{36}$/.test(iid)) throw new HttpError(404, 'not_found');
      if (action === 'revoke') {
        const [row] = await db`UPDATE integrations SET revoked_at = COALESCE(revoked_at, now()) WHERE id = ${iid} RETURNING *`;
        if (!row) throw new HttpError(404, 'not_found');
        return { integration: dto(ev, row) };
      }
      const token = newToken();
      const [row] = await db`UPDATE integrations SET token_hash = ${sha256(token)}, token_prefix = ${token.slice(0, 10)}, revoked_at = NULL WHERE id = ${iid} RETURNING *`;
      if (!row) throw new HttpError(404, 'not_found');
      return { integration: dto(ev, row), token };
    });
  }

  // ---- Webhook ----
  app.post('/api/v1/ingest/:slug/lorawan/:kind', { bodyLimit: 1_048_576 }, async (req, reply) => {
    const { slug, kind } = req.params as { slug: string; kind: string };
    if (!(LORAWAN_KINDS as readonly string[]).includes(kind)) throw new HttpError(404, 'not_found');
    const ev = await resolveLiveEvent(ctx, slug, req.ip);
    const auth = req.headers.authorization ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!token) throw new HttpError(401, 'unauthorized', 'missing integration bearer token');
    const db = ctx.eventDbs.get(ev, 'ingest');
    const [integ] = await db`SELECT id, decoder FROM integrations WHERE token_hash = ${sha256(token)} AND kind = ${kind} AND revoked_at IS NULL`;
    if (!integ) throw new HttpError(401, 'unauthorized', 'invalid, revoked or wrong-kind integration token');

    const decoder = integ.decoder as LorawanDecoder;
    const n = (kind as LorawanKind) === 'ttn' ? fromTtn(req.body, decoder) : fromChirpstack(req.body, decoder, (req.query as { event?: string }).event);
    const count = (col: 'accepted' | 'rejected' | 'ignored', err: string | null = null) =>
      db`UPDATE integrations SET last_seen_at = now(), uplinks = uplinks + ${col === 'ignored' ? 0 : 1},
           accepted = accepted + ${col === 'accepted' ? 1 : 0}, rejected = rejected + ${col === 'rejected' ? 1 : 0}, ignored = ignored + ${col === 'ignored' ? 1 : 0},
           last_error = COALESCE(${err}, last_error) WHERE id = ${integ.id}`;
    const keep = (body: unknown) => { const s = JSON.stringify(body ?? null); return s.length <= MAX_REJECTED_BODY ? body : { truncated: s.slice(0, MAX_REJECTED_BODY) }; };

    if (n.kind === 'ignored') { await count('ignored'); reply.code(202); return { status: 'ignored', reason: n.reason }; }
    if (n.kind === 'invalid') {
      await storeRejected(db, null, [{ errors: [`${kind} webhook: ${n.error}`], payload: keep(req.body) }]);
      await count('rejected', n.error);
      throw new HttpError(400, 'invalid_uplink', n.error);
    }
    const device = await deviceByDevEui(db, n.devEui);
    if (!device || device.revoked) {
      // 202, not 4xx: the network server must not retry forever for a device this event doesn't track.
      const why = !device ? `unknown DevEUI ${n.devEui}: register a device with this DevEUI` : `device with DevEUI ${n.devEui} is revoked`;
      await storeRejected(db, device?.id ?? null, [{ errors: [why], payload: n.message }]);
      await count('rejected', why);
      reply.code(202);
      return { status: 'rejected', reason: why };
    }
    const summary = await ingestMessages(ev, db, device, [n.message], 'lorawan');
    const r = summary.results[0];
    await count(r.status === 'rejected' ? 'rejected' : 'accepted', r.status === 'rejected' ? (r.errors ?? []).join('; ') : null);
    reply.code(200);
    return { status: r.status, deviceId: device.device_key, messageId: r.message_id, ...(r.errors ? { errors: r.errors } : {}), ...(n.notes.length ? { notes: n.notes } : {}) };
  });
}
