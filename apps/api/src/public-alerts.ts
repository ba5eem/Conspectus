/**
 * What a public event page may say about each alert type (#57, ADR 0045).
 *
 * The stored alert message is written for the organiser: it names rules, other devices and raw values. The public
 * page never shows it. Instead each alert kind has an explicit rule here that builds the public text from
 * structured data and only what the owner disclosed. A kind with no entry is not shown at all, so a newly added
 * alert type stays private until someone writes its policy (a unit test fails until they do).
 */

export interface PublicAlertInput {
  kind: string; deviceId: string; measuredAt: unknown; value: number | null; field: string | null;
  geofenceId: string | null; otherDeviceId: string | null;
}

export interface PublicAlertContext {
  /** Fields the owner chose to show publicly. */
  fields: ReadonlySet<string>;
  /** Display labels for fields, by name. */
  labels: ReadonlyMap<string, string>;
  /** Current geofence names, by id (the disclosure text says geofence names are shown). */
  geofences: ReadonlyMap<string, string>;
  /** Devices that may appear publicly at all (excludes revoked and participant devices). */
  visible: ReadonlySet<string>;
}

type Policy = (a: PublicAlertInput, c: PublicAlertContext) => string | null;

const fieldValue: Policy = (a, c) =>
  a.field !== null && c.fields.has(a.field) && a.value !== null
    ? `${a.deviceId}: ${c.labels.get(a.field) ?? a.field} = ${a.value}`
    : `${a.kind === 'condition' ? 'Condition' : 'Threshold'} alert on ${a.deviceId}`;

const crossing = (verb: string): Policy => (a, c) => {
  const name = a.geofenceId !== null ? c.geofences.get(String(a.geofenceId)) : undefined;
  return `${a.deviceId} ${verb} ${name ?? 'a geofence'}`;
};

export const PUBLIC_ALERT_POLICY: Readonly<Record<string, Policy>> = {
  geofence_enter: crossing('entered'),
  geofence_exit: crossing('exited'),
  // Value shown only when the field the alert measured (at the time it fired) is disclosed.
  threshold: fieldValue,
  condition: fieldValue,
  offline: (a) => `${a.deviceId} stopped reporting`,
  // Positions are public already; the zone itself is rule configuration and is not named.
  dwell: (a) => `${a.deviceId} stayed in a zone${a.value !== null ? ` for ${Math.round(a.value)} s` : ''}`,
  // Names the other device only if that device is itself public; otherwise the alert is not shown.
  proximity: (a, c) => (a.otherDeviceId !== null && c.visible.has(a.otherDeviceId) ? `${a.deviceId} is near ${a.otherDeviceId}` : null),
};

export function publicAlert(a: PublicAlertInput, c: PublicAlertContext): { kind: string; deviceId: string; measuredAt: unknown; message: string } | null {
  if (!c.visible.has(a.deviceId)) return null;
  const policy = Object.hasOwn(PUBLIC_ALERT_POLICY, a.kind) ? PUBLIC_ALERT_POLICY[a.kind] : undefined;
  const message = policy ? policy(a, c) : null;
  return message === null ? null : { kind: a.kind, deviceId: a.deviceId, measuredAt: a.measuredAt, message };
}
