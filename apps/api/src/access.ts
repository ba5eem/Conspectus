import type { FastifyRequest } from 'fastify';
import { HttpError, UUID_RE, type Ctx } from './context.ts';
import type { User } from './routes/auth.ts';
import { ipAllowed } from './ipallow.ts';

/**
 * Event access control (ADR 0017). Every event route resolves the caller's role on the server:
 *   owner    - created the event; everything, including team management and destruction
 *   admin    - event administrator; everything except team management and destruction
 *   observer - read-only dashboard: map, playback, analytics, alerts, annotations, existing reports
 * Unknown events and events the caller has no role in are 404 (no existence leak); a known role
 * without enough rights is 403.
 */
export type Role = 'owner' | 'admin' | 'observer';
export type Need = 'view' | 'edit' | 'own';
const RANK: Record<Role, number> = { observer: 1, admin: 2, owner: 3 };
const NEED: Record<Need, number> = { view: 1, edit: 2, own: 3 };

export const can = (role: Role, need: Need) => RANK[role] >= NEED[need];

/** Default by HTTP method: reads need "view", writes need "edit". */
export const needFor = (req: FastifyRequest): Need => (req.method === 'GET' || req.method === 'HEAD' ? 'view' : 'edit');

/**
 * The one access decision for an event (#62), used by every HTTP route (loadEventFor) and re-applied every few
 * seconds to established live WebSocket connections, so a change to account, membership, role or the dashboard
 * allowlist takes effect on both the same way. `role` is null when the caller has no role in the event (or the
 * account or session is no longer valid). Returns null when access is allowed.
 */
export function accessDenial(role: Role | null, dashboardCidrs: string[] | null, ip: string, need: Need): HttpError | null {
  if (role === null) return new HttpError(404, 'not_found');
  // Dashboard IP allowlist (ADR 0018) applies to everyone with access, owner included.
  if (!ipAllowed(ip, dashboardCidrs ?? [])) return new HttpError(403, 'ip_not_allowed', 'this event only allows dashboard access from approved networks');
  if (!can(role, need)) return new HttpError(403, 'forbidden', need === 'own' ? 'only the event owner can do this' : 'your role on this event is read-only (observer)', { role });
  return null;
}

export async function loadEventFor(ctx: Ctx, req: FastifyRequest, user: User, id: string, need: Need): Promise<{ ev: any; role: Role }> {
  if (!UUID_RE.test(id)) throw new HttpError(404, 'not_found');
  const [ev] = await ctx.sql`
    SELECT e.*, CASE WHEN e.owner_id = ${user.id} THEN 'owner' ELSE m.role END AS my_role
    FROM events e LEFT JOIN event_members m ON m.event_id = e.id AND m.email = ${user.email}
    WHERE e.id = ${id} AND (e.owner_id = ${user.id} OR m.email IS NOT NULL)`;
  const denial = accessDenial((ev?.my_role as Role | undefined) ?? null, ev?.dashboard_cidrs ?? null, req.ip, need);
  if (denial) throw denial;
  return { ev, role: ev.my_role as Role };
}
