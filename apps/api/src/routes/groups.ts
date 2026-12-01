import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { HttpError, UUID_RE, parseBody, type Ctx } from '../context.ts';
import { loadEventFor, needFor, type Need } from '../access.ts';
import { requireUser } from './auth.ts';

/**
 * Device groups (ADR 0022): named, coloured sets of devices used for filtering, comparison,
 * alert targeting, reports and exports. A device may belong to several groups.
 */
const DEVICE_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const groupSchema = z.object({
  name: z.string().trim().min(1).max(60),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  description: z.string().max(300).optional(),
});
export const GROUP_PALETTE = ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'];

export function registerGroups(app: FastifyInstance, ctx: Ctx): void {
  async function scope(req: FastifyRequest, need: Need = needFor(req)) {
    const user = await requireUser(ctx, req);
    const { ev } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, need);
    return { db: ctx.eventDbs.get(ev) };
  }
  const gid = (req: FastifyRequest) => { const { gid: g } = req.params as { gid: string }; if (!UUID_RE.test(g)) throw new HttpError(404, 'not_found'); return g; };
  const conflict = (e: any) => { if (e?.code === '23505') throw new HttpError(409, 'group_exists', 'a group with that name already exists'); throw e; };

  app.get('/api/events/:id/groups', async (req) => {
    const { db } = await scope(req);
    const rows = await db`
      SELECT g.id, g.name, g.color, g.description, coalesce(array_agg(d.device_key ORDER BY d.device_key) FILTER (WHERE d.id IS NOT NULL), '{}') AS devices
      FROM device_groups g LEFT JOIN device_group_members m ON m.group_id = g.id LEFT JOIN devices d ON d.id = m.device_id
      GROUP BY g.id ORDER BY g.name`;
    return { groups: rows.map((g: any) => ({ id: g.id, name: g.name, color: g.color, description: g.description, devices: g.devices })) };
  });

  app.post('/api/events/:id/groups', async (req, reply) => {
    const { db } = await scope(req);
    const b = parseBody(groupSchema, req.body);
    const [{ n }] = await db`SELECT count(*)::int AS n FROM device_groups`;
    if (n >= 50) throw new HttpError(409, 'too_many_groups', 'at most 50 groups per event');
    const [row] = await db`INSERT INTO device_groups (name, color, description) VALUES (${b.name}, ${b.color ?? GROUP_PALETTE[n % GROUP_PALETTE.length]}, ${b.description ?? ''})
      RETURNING id, name, color, description`.catch(conflict);
    reply.code(201);
    return { group: { ...row, devices: [] } };
  });

  app.patch('/api/events/:id/groups/:gid', async (req) => {
    const { db } = await scope(req);
    const b = parseBody(groupSchema.partial(), req.body);
    const [row] = await db`UPDATE device_groups SET name = COALESCE(${b.name ?? null}, name), color = COALESCE(${b.color ?? null}, color),
      description = COALESCE(${b.description ?? null}, description) WHERE id = ${gid(req)} RETURNING id, name, color, description`.catch(conflict);
    if (!row) throw new HttpError(404, 'not_found');
    return { group: row };
  });

  app.delete('/api/events/:id/groups/:gid', async (req) => {
    const { db } = await scope(req);
    const rows = await db`DELETE FROM device_groups WHERE id = ${gid(req)} RETURNING id`;
    if (!rows.length) throw new HttpError(404, 'not_found');
    return { ok: true };
  });

  /** Replaces the group's members with the given device IDs. */
  app.put('/api/events/:id/groups/:gid/devices', async (req) => {
    const { db } = await scope(req);
    const { deviceIds } = parseBody(z.object({ deviceIds: z.array(z.string().regex(DEVICE_KEY_RE)).max(1000) }), req.body);
    const g = gid(req);
    if (!(await db`SELECT 1 FROM device_groups WHERE id = ${g}`).length) throw new HttpError(404, 'not_found');
    const found = deviceIds.length ? await db`SELECT id, device_key FROM devices WHERE device_key = ANY(${deviceIds}::text[])` : [];
    const missing = deviceIds.filter((k) => !found.some((f: any) => f.device_key === k));
    if (missing.length) throw new HttpError(400, 'unknown_devices', `unknown devices: ${missing.slice(0, 10).join(', ')}`);
    await db.begin(async (tx: any) => {
      await tx`DELETE FROM device_group_members WHERE group_id = ${g}`;
      if (found.length) await tx`INSERT INTO device_group_members (group_id, device_id) SELECT ${g}, unnest(${found.map((f: any) => f.id)}::uuid[])`;
    });
    return { groupId: g, devices: found.map((f: any) => f.device_key).sort() };
  });
}
