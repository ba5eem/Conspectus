import type { Sql, TransactionSql } from 'postgres';

/**
 * Alert rule evaluation (S21, ADR 0027). Data-driven only: no user code. Every rule kind reduces to
 * "is the condition true for this device at this measured time?", and one shared state machine adds
 * persistence, cooldown, resolution and the historical flag for delayed data.
 */
type Db = Sql | TransactionSql;

/** Data measured longer ago than this (at receipt) is historical: it can't raise a current alert. */
export const LATE_ALERT_MS = Number(process.env.ALERT_LATE_SECONDS ?? 120) * 1000;

export function isDelayed(measuredAt: Date, receivedAt: Date, expectedIntervalSeconds?: number | null): boolean {
  const allowance = Math.max(LATE_ALERT_MS, (expectedIntervalSeconds ?? 0) * 3000);
  return receivedAt.getTime() - measuredAt.getTime() > allowance;
}

export function compareNumber(op: string, v: number, t: number): boolean {
  switch (op) {
    case '>': return v > t;
    case '>=': return v >= t;
    case '<': return v < t;
    case '<=': return v <= t;
    case '=': return v === t;
    case '!=': return v !== t;
    default: return false;
  }
}

/** Condition rules on string, boolean and enum fields. Returns null when the field is absent (no evaluation). */
export function conditionHolds(op: string, value: unknown, expected: string | null): boolean | null {
  if (value === undefined || value === null) return null;
  if (op === 'is_true') return typeof value === 'boolean' ? value === true : null;
  if (op === 'is_false') return typeof value === 'boolean' ? value === false : null;
  const s = typeof value === 'string' ? value : typeof value === 'boolean' || typeof value === 'number' ? String(value) : null;
  if (s === null || expected === null) return null;
  switch (op) {
    case '=': return s === expected;
    case '!=': return s !== expected;
    case 'contains': return s.toLowerCase().includes(expected.toLowerCase());
    case 'not_contains': return !s.toLowerCase().includes(expected.toLowerCase());
    default: return null;
  }
}

export interface RuleRow {
  id: string; name: string; kind: string; severity: string; cooldown_seconds: number; persistence_seconds: number;
  field: string | null; op: string; threshold: number | null; value_text: string | null; duration_seconds: number | null;
  geofence_id: string | null; distance_m: number | null; other_group_id: string | null;
  firing: boolean | null; pending_since: Date | null; open_alert_id: string | null; last_fired_at: Date | null; open_historical: boolean | null;
}

export interface Outcome { condition: boolean; message: string; value?: number | null; otherDeviceId?: string | null }

/**
 * Shared state machine for one (rule, device):
 * - the condition must hold for `persistence_seconds` of measured time before firing;
 * - a new alert is raised at most once per `cooldown_seconds`;
 * - when the condition clears, the open alert is resolved (condition_cleared);
 * - delayed data raises a *historical* alert (already resolved, resolution "historical"); if the
 *   condition is still true when current data arrives, a current alert is raised then.
 */
export async function applyOutcome(tx: Db, r: RuleRow, deviceId: string, o: Outcome, measuredAt: Date, receivedAt: Date, delayed: boolean): Promise<void> {
  let pendingSince = r.pending_since;
  let firing = !!r.firing;
  let openAlertId = r.open_alert_id;
  let lastFiredAt = r.last_fired_at;

  const raise = async () => {
    if (lastFiredAt && r.cooldown_seconds > 0 && measuredAt.getTime() - lastFiredAt.getTime() < r.cooldown_seconds * 1000 && !delayed) {
      return; // within cooldown: firing, but no new alert
    }
    const [a] = await tx`INSERT INTO alerts (kind, device_id, rule_id, measured_at, received_at, value, message, severity, historical, status, resolved_at, resolution, other_device_id, field)
      VALUES (${r.kind}, ${deviceId}, ${r.id}, ${measuredAt}, ${receivedAt}, ${o.value ?? null}, ${o.message}, ${r.severity}, ${delayed},
        ${delayed ? 'resolved' : 'open'}, ${delayed ? new Date() : null}, ${delayed ? 'historical' : null}, ${o.otherDeviceId ?? null},
        ${r.kind === 'threshold' || r.kind === 'condition' ? r.field : null})
      RETURNING id`;
    openAlertId = String(a.id);
    if (!delayed) lastFiredAt = measuredAt;
  };

  if (o.condition) {
    pendingSince ??= measuredAt;
    const held = measuredAt.getTime() - pendingSince.getTime() >= r.persistence_seconds * 1000;
    if (held && !firing) { firing = true; await raise(); }
    else if (held && firing && !delayed && (r.open_historical || openAlertId === null) && !(lastFiredAt && measuredAt.getTime() - lastFiredAt.getTime() < r.cooldown_seconds * 1000)) {
      // Became known from delayed data and is still true now: raise it as a current alert.
      await raise();
    }
  } else {
    pendingSince = null;
    if (firing) {
      firing = false;
      if (openAlertId) {
        await tx`UPDATE alerts SET status = 'resolved', resolved_at = now(), resolution = 'condition_cleared'
          WHERE id = ${openAlertId} AND status <> 'resolved'`;
      }
      openAlertId = null;
    }
  }
  await tx`INSERT INTO alert_rule_state (rule_id, device_id, firing, measured_at, pending_since, open_alert_id, last_fired_at)
    VALUES (${r.id}, ${deviceId}, ${firing}, ${measuredAt}, ${pendingSince}, ${openAlertId}, ${lastFiredAt})
    ON CONFLICT (rule_id, device_id) DO UPDATE SET firing = EXCLUDED.firing, measured_at = EXCLUDED.measured_at,
      pending_since = EXCLUDED.pending_since, open_alert_id = EXCLUDED.open_alert_id, last_fired_at = EXCLUDED.last_fired_at`;
}

/** Rules (all kinds except offline) that apply to a device, with its evaluation state. */
export async function rulesFor(tx: Db, deviceId: string): Promise<RuleRow[]> {
  return tx`
    SELECT r.id, r.name, r.kind, r.severity, r.cooldown_seconds, r.persistence_seconds, r.field, r.op, r.threshold, r.value_text,
           r.duration_seconds, r.geofence_id, r.distance_m, r.other_group_id,
           s.firing, s.pending_since, s.open_alert_id, s.last_fired_at, a.historical AS open_historical
    FROM alert_rules r
    LEFT JOIN alert_rule_state s ON s.rule_id = r.id AND s.device_id = ${deviceId}
    LEFT JOIN alerts a ON a.id = s.open_alert_id
    WHERE r.active AND r.kind <> 'offline'
      AND (r.target_device_id IS NULL OR r.target_device_id = ${deviceId})
      AND (r.target_group_id IS NULL OR EXISTS (SELECT 1 FROM device_group_members m WHERE m.group_id = r.target_group_id AND m.device_id = ${deviceId}))
    ORDER BY r.created_at` as unknown as Promise<RuleRow[]>;
}

/**
 * Offline rules: "no report received for N seconds", judged by receipt time (an operational, current
 * condition). Runs on a timer in the worker. Devices that never reported count from registration.
 */
export async function evaluateOfflineRules(sql: Sql, now = new Date()): Promise<number> {
  const rules = await sql`SELECT * FROM alert_rules WHERE active AND kind = 'offline'`;
  let raised = 0;
  for (const rule of rules) {
    const rows = await sql`
      SELECT d.id AS device_id, d.device_key, COALESCE(st.received_at, d.created_at) AS last_seen,
             s.firing, s.pending_since, s.open_alert_id, s.last_fired_at, a.historical AS open_historical
      FROM devices d
      LEFT JOIN device_state st ON st.device_id = d.id
      LEFT JOIN alert_rule_state s ON s.rule_id = ${rule.id} AND s.device_id = d.id
      LEFT JOIN alerts a ON a.id = s.open_alert_id
      WHERE d.revoked_at IS NULL
        AND (${rule.target_device_id}::uuid IS NULL OR d.id = ${rule.target_device_id})
        AND (${rule.target_group_id}::uuid IS NULL OR EXISTS (SELECT 1 FROM device_group_members m WHERE m.group_id = ${rule.target_group_id} AND m.device_id = d.id))`;
    for (const d of rows) {
      const silentMs = now.getTime() - new Date(d.last_seen).getTime();
      const condition = silentMs >= rule.duration_seconds * 1000;
      if (condition === !!d.firing) continue; // nothing changes
      await sql.begin(async (tx) => {
        await applyOutcome(tx, { ...(rule as any), ...d, persistence_seconds: 0 } as RuleRow, d.device_id,
          { condition, message: `${d.device_key}: no report for ${Math.round(silentMs / 1000)} s (rule "${rule.name}", limit ${rule.duration_seconds} s)` },
          now, now, false);
      });
      if (condition) raised++;
    }
  }
  return raised;
}
