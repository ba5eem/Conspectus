/**
 * LoRaWAN network-server adapters (ADR 0016). Conspectus is not a network server: The Things Stack
 * or ChirpStack handles radio, joins and security, then forwards decoded uplinks to Conspectus
 * through its HTTP integration. These pure functions turn those webhook bodies into ordinary
 * telemetry messages for the shared ingestion pipeline. No user-supplied decoder code ever runs:
 * payloads are either decoded by the network server or by the built-in Cayenne LPP decoder.
 */
export const LORAWAN_KINDS = ['ttn', 'chirpstack'] as const;
export type LorawanKind = (typeof LORAWAN_KINDS)[number];
export const LORAWAN_DECODERS = ['network', 'cayenne-lpp', 'none'] as const;
export type LorawanDecoder = (typeof LORAWAN_DECODERS)[number];
export const DEV_EUI_RE = /^[0-9a-f]{16}$/;

export type Normalized =
  | { kind: 'uplink'; devEui: string; message: Record<string, unknown>; notes: string[] }
  | { kind: 'ignored'; reason: string }
  | { kind: 'invalid'; error: string; devEui?: string };

export const normalizeDevEui = (v: unknown): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[-:\s]/g, '').toLowerCase();
  return DEV_EUI_RE.test(s) ? s : null;
};

const isObj = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** Flattens a decoded payload one level deep (nested objects become a_b keys), keeping scalars. */
function flattenDecoded(obj: Record<string, unknown>, prefix = '', out: Record<string, unknown> = {}, depth = 0): Record<string, unknown> {
  for (const [k, v] of Object.entries(obj)) {
    const key = `${prefix}${k}`.replace(/[^A-Za-z0-9_]/g, '_').replace(/^([0-9])/, '_$1').slice(0, 63);
    if (isObj(v) && depth < 2) flattenDecoded(v, `${key}_`, out, depth + 1);
    else if (v === null || ['number', 'string', 'boolean'].includes(typeof v)) out[key] = v;
    else out[key] = JSON.stringify(v).slice(0, 4000);
  }
  return out;
}

/** Radio metadata from the gateways that heard the uplink: strongest signal wins. */
function radio(rx: any[], get: (g: any) => { rssi?: number; snr?: number }) {
  const sig = rx.map(get).filter((g) => g.rssi !== undefined);
  const best = sig.sort((a, b) => (b.rssi! - a.rssi!))[0];
  return { lora_rssi: best?.rssi, lora_snr: best?.snr, lora_gateways: rx.length };
}

function decodePayload(decoder: LorawanDecoder, networkDecoded: unknown, rawB64: unknown, notes: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (typeof rawB64 === 'string' && rawB64) out.lora_payload_b64 = rawB64.slice(0, 1000);
  if (decoder === 'network') {
    if (isObj(networkDecoded)) Object.assign(out, flattenDecoded(networkDecoded));
    else notes.push('network server sent no decoded payload; configure a payload formatter/codec there');
  } else if (decoder === 'cayenne-lpp') {
    if (typeof rawB64 !== 'string' || !rawB64) notes.push('no raw payload to decode');
    else {
      const r = decodeCayenneLpp(Buffer.from(rawB64, 'base64'));
      Object.assign(out, r.fields);
      if (r.error) notes.push(`Cayenne LPP: ${r.error}`);
    }
  }
  return out;
}

/** The Things Stack (v3) HTTP webhook body. Only uplink_message events are telemetry. */
export function fromTtn(body: unknown, decoder: LorawanDecoder): Normalized {
  if (!isObj(body)) return { kind: 'invalid', error: 'body must be a JSON object' };
  const ids = body.end_device_ids ?? {};
  const devEui = normalizeDevEui(ids.dev_eui);
  const up = body.uplink_message;
  if (!isObj(up)) {
    const type = Object.keys(body).find((k) => k.endsWith('_message') || ['join_accept', 'location_solved', 'service_data'].includes(k)) ?? 'unknown';
    return { kind: 'ignored', reason: `not an uplink (${type})` };
  }
  if (!devEui) return { kind: 'invalid', error: 'end_device_ids.dev_eui missing or not 16 hex digits' };
  const receivedAt = typeof up.received_at === 'string' ? up.received_at : typeof body.received_at === 'string' ? body.received_at : null;
  if (!receivedAt || Number.isNaN(Date.parse(receivedAt))) return { kind: 'invalid', error: 'uplink_message.received_at missing', devEui };
  const fCnt = num(up.f_cnt) ?? 0;
  const notes: string[] = [];
  const rx: any[] = Array.isArray(up.rx_metadata) ? up.rx_metadata : [];
  const lora = up.settings?.data_rate?.lora ?? {};
  const loc = isObj(up.locations) ? (up.locations['frm-payload'] ?? up.locations.user ?? Object.values(up.locations)[0]) : undefined;
  const message: Record<string, unknown> = {
    // Network-server retries resend the same uplink: same DevEUI, frame counter and receive time.
    message_id: `${devEui}-${fCnt}-${Date.parse(receivedAt)}`,
    timestamp: new Date(receivedAt).toISOString(),
    ...decodePayload(decoder, up.decoded_payload, up.frm_payload, notes),
    lora_f_port: num(up.f_port), lora_f_cnt: fCnt,
    ...radio(rx, (g) => ({ rssi: num(g.rssi) ?? num(g.channel_rssi), snr: num(g.snr) })),
    lora_sf: num(lora.spreading_factor), lora_frequency: up.settings?.frequency ? Number(up.settings.frequency) : undefined,
    ...(isObj(loc) && num(loc.latitude) !== undefined ? { lora_location_lat: loc.latitude, lora_location_lon: loc.longitude } : {}),
  };
  return { kind: 'uplink', devEui, message: prune(message), notes };
}

/** ChirpStack (v4) HTTP integration "up" event (JSON marshaler). */
export function fromChirpstack(body: unknown, decoder: LorawanDecoder, event: string | undefined): Normalized {
  if (event && event !== 'up') return { kind: 'ignored', reason: `not an uplink (${event})` };
  if (!isObj(body)) return { kind: 'invalid', error: 'body must be a JSON object' };
  const devEui = normalizeDevEui(body.deviceInfo?.devEui);
  if (!devEui) return { kind: 'invalid', error: 'deviceInfo.devEui missing or not 16 hex digits' };
  const time = typeof body.time === 'string' ? body.time : null;
  if (!time || Number.isNaN(Date.parse(time))) return { kind: 'invalid', error: 'time missing', devEui };
  const notes: string[] = [];
  const rx: any[] = Array.isArray(body.rxInfo) ? body.rxInfo : [];
  const lora = body.txInfo?.modulation?.lora ?? {};
  const fCnt = num(body.fCnt) ?? 0;
  const message: Record<string, unknown> = {
    message_id: typeof body.deduplicationId === 'string' && body.deduplicationId ? body.deduplicationId.slice(0, 128) : `${devEui}-${fCnt}-${Date.parse(time)}`,
    timestamp: new Date(time).toISOString(),
    ...decodePayload(decoder, body.object, body.data, notes),
    lora_f_port: num(body.fPort), lora_f_cnt: fCnt,
    ...radio(rx, (g) => ({ rssi: num(g.rssi), snr: num(g.snr) })),
    lora_sf: num(lora.spreadingFactor), lora_frequency: num(body.txInfo?.frequency),
  };
  return { kind: 'uplink', devEui, message: prune(message), notes };
}

const prune = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

// ---------------------------------------------------------------------------------------------
// Cayenne LPP (Low Power Payload) decoder: a fixed, well-known binary format (channel, type, data).
// Field names follow the common <type>_<channel> convention, e.g. temperature_1, latitude_2.

const LPP: Record<number, { name: string; size: number; read: (b: Buffer, o: number) => Record<string, number> }> = {
  0x00: { name: 'digital_in', size: 1, read: (b, o) => ({ '': b.readUInt8(o) }) },
  0x01: { name: 'digital_out', size: 1, read: (b, o) => ({ '': b.readUInt8(o) }) },
  0x02: { name: 'analog_in', size: 2, read: (b, o) => ({ '': b.readInt16BE(o) / 100 }) },
  0x03: { name: 'analog_out', size: 2, read: (b, o) => ({ '': b.readInt16BE(o) / 100 }) },
  0x65: { name: 'illuminance', size: 2, read: (b, o) => ({ '': b.readUInt16BE(o) }) },
  0x66: { name: 'presence', size: 1, read: (b, o) => ({ '': b.readUInt8(o) }) },
  0x67: { name: 'temperature', size: 2, read: (b, o) => ({ '': b.readInt16BE(o) / 10 }) },
  0x68: { name: 'humidity', size: 1, read: (b, o) => ({ '': b.readUInt8(o) / 2 }) },
  0x71: { name: 'accelerometer', size: 6, read: (b, o) => ({ x: b.readInt16BE(o) / 1000, y: b.readInt16BE(o + 2) / 1000, z: b.readInt16BE(o + 4) / 1000 }) },
  0x73: { name: 'barometer', size: 2, read: (b, o) => ({ '': b.readUInt16BE(o) / 10 }) },
  0x86: { name: 'gyrometer', size: 6, read: (b, o) => ({ x: b.readInt16BE(o) / 100, y: b.readInt16BE(o + 2) / 100, z: b.readInt16BE(o + 4) / 100 }) },
  0x88: { name: 'gps', size: 9, read: (b, o) => ({ latitude: b.readIntBE(o, 3) / 10000, longitude: b.readIntBE(o + 3, 3) / 10000, altitude: b.readIntBE(o + 6, 3) / 100 }) },
};

export function decodeCayenneLpp(buf: Buffer): { fields: Record<string, number>; error?: string } {
  const fields: Record<string, number> = {};
  let o = 0;
  while (o < buf.length) {
    if (o + 2 > buf.length) return { fields, error: `truncated at byte ${o}` };
    const ch = buf.readUInt8(o);
    const t = LPP[buf.readUInt8(o + 1)];
    if (!t) return { fields, error: `unknown type 0x${buf.readUInt8(o + 1).toString(16)} at byte ${o + 1}` };
    if (o + 2 + t.size > buf.length) return { fields, error: `truncated ${t.name} at byte ${o}` };
    for (const [sub, v] of Object.entries(t.read(buf, o + 2))) {
      const name = t.name === 'gps' ? `${sub}_${ch}` : sub ? `${t.name}_${sub}_${ch}` : `${t.name}_${ch}`;
      fields[name] = Math.round(v * 1e6) / 1e6;
    }
    o += 2 + t.size;
  }
  return { fields };
}

/** Encoder for the simulator and tests (temperature, humidity, GPS and analog values). */
export function encodeCayenneLpp(items: ({ ch: number; type: 'temperature' | 'humidity' | 'analog_in'; value: number } | { ch: number; type: 'gps'; lat: number; lon: number; alt: number })[]): Buffer {
  const parts: Buffer[] = [];
  for (const it of items) {
    if (it.type === 'gps') {
      const b = Buffer.alloc(11);
      b.writeUInt8(it.ch, 0); b.writeUInt8(0x88, 1);
      b.writeIntBE(Math.round(it.lat * 10000), 2, 3); b.writeIntBE(Math.round(it.lon * 10000), 5, 3); b.writeIntBE(Math.round(it.alt * 100), 8, 3);
      parts.push(b);
    } else if (it.type === 'humidity') {
      parts.push(Buffer.from([it.ch, 0x68, Math.round(it.value * 2)]));
    } else {
      const b = Buffer.alloc(4);
      b.writeUInt8(it.ch, 0); b.writeUInt8(it.type === 'temperature' ? 0x67 : 0x02, 1);
      b.writeInt16BE(Math.round(it.value * (it.type === 'temperature' ? 10 : 100)), 2);
      parts.push(b);
    }
  }
  return Buffer.concat(parts);
}
