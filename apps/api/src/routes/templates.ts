import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { BUILTIN_TEMPLATES, blueprintSchema, type Blueprint } from '#shared/templates.ts';
import { HttpError, UUID_RE, parseBody, type Ctx } from '../context.ts';
import { loadEventFor } from '../access.ts';
import { snapshotBlueprint } from '../blueprint.ts';
import { requireUser, type User } from './auth.ts';

/** Event templates (ADR 0023): built-in starters plus each researcher's own saved setups. */
export async function resolveTemplate(ctx: Ctx, user: User, id: string): Promise<{ name: string; blueprint: Blueprint }> {
  const builtin = BUILTIN_TEMPLATES.find((t) => t.id === id);
  if (builtin) return { name: builtin.name, blueprint: builtin.blueprint };
  if (!UUID_RE.test(id)) throw new HttpError(404, 'template_not_found');
  const [t] = await ctx.sql`SELECT name, blueprint FROM event_templates WHERE id = ${id} AND owner_id = ${user.id}`;
  if (!t) throw new HttpError(404, 'template_not_found');
  return { name: t.name, blueprint: blueprintSchema.parse(t.blueprint) };
}

const summarize = (bp: Blueprint) => ({
  fields: bp.schema?.fields.length ?? 0, groups: bp.groups.length, geofences: bp.geofences.length, rules: bp.rules.length,
  mapCenter: bp.mapCenter ?? null, timezone: bp.timezone ?? null, preflightDays: bp.preflightDays ?? null, expectedDevices: bp.expectedDevices ?? null,
});

export function registerTemplates(app: FastifyInstance, ctx: Ctx): void {
  app.get('/api/templates', async (req) => {
    const user = await requireUser(ctx, req);
    const mine = await ctx.sql`SELECT id, name, description, blueprint, created_at FROM event_templates WHERE owner_id = ${user.id} ORDER BY created_at DESC`;
    return {
      templates: [
        ...BUILTIN_TEMPLATES.map((t) => ({ id: t.id, name: t.name, description: t.description, builtIn: true, contents: summarize(t.blueprint) })),
        ...mine.map((t: any) => ({ id: t.id, name: t.name, description: t.description, builtIn: false, createdAt: t.created_at, contents: summarize(blueprintSchema.parse(t.blueprint)) })),
      ],
    };
  });

  app.get('/api/templates/:tid', async (req) => {
    const user = await requireUser(ctx, req);
    const t = await resolveTemplate(ctx, user, (req.params as { tid: string }).tid);
    return { template: { name: t.name, blueprint: t.blueprint } };
  });

  /** Saves an event's current setup (schema, groups, geofences, rules, map view) as a template. */
  app.post('/api/events/:id/save-template', async (req, reply) => {
    const user = await requireUser(ctx, req);
    const { ev } = await loadEventFor(ctx, req, user, (req.params as { id: string }).id, 'edit');
    const b = parseBody(z.object({
      name: z.string().trim().min(1).max(80), description: z.string().max(500).default(''),
      /**
       * Geographic data (geofences, map centre) outlives the event in a template, so it is saved only with
       * explicit consent (SPEC §18). Without it the template keeps schema, groups and rules only.
       */
      includeLocations: z.boolean().default(false),
      locationConsent: z.boolean().default(false),
    }).refine((x) => !x.includeLocations || x.locationConsent, { message: 'saving geofences and the map location requires locationConsent: true', path: ['locationConsent'] }), req.body);
    const [{ n }] = await ctx.sql`SELECT count(*)::int AS n FROM event_templates WHERE owner_id = ${user.id}`;
    if (n >= 50) throw new HttpError(409, 'too_many_templates', 'at most 50 templates per account');
    const full = await snapshotBlueprint(ctx.eventDbs.get(ev), ev);
    const bp = b.includeLocations ? full : { ...full, geofences: [], mapCenter: undefined };
    if (b.includeLocations) await ctx.sql`INSERT INTO audit_log (actor, action, event_id, detail) VALUES (${user.email}, 'template.saved_with_locations', ${ev.id}, ${ctx.sql.json({ name: b.name, geofences: full.geofences.length })})`;
    const [row] = await ctx.sql`INSERT INTO event_templates (owner_id, name, description, blueprint) VALUES (${user.id}, ${b.name}, ${b.description}, ${ctx.sql.json(bp as any)}) RETURNING id`;
    reply.code(201);
    return { template: { id: row.id, name: b.name, description: b.description, builtIn: false, contents: summarize(bp) } };
  });

  app.delete('/api/templates/:tid', async (req) => {
    const user = await requireUser(ctx, req);
    const { tid } = req.params as { tid: string };
    if (!UUID_RE.test(tid)) throw new HttpError(404, 'not_found');
    const rows = await ctx.sql`DELETE FROM event_templates WHERE id = ${tid} AND owner_id = ${user.id} RETURNING id`;
    if (!rows.length) throw new HttpError(404, 'not_found');
    return { ok: true };
  });
}
