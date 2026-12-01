import { describe, expect, it } from 'vitest';
import { decodeCayenneLpp, encodeCayenneLpp, fromChirpstack, fromTtn, normalizeDevEui } from '#shared/lorawan.ts';
import { chirpstackUplink, ttnUplink } from '../fixtures/lorawan.ts';

const EUI = '70B3D57ED0051234';

describe('LoRaWAN adapters (ADR 0016)', () => {
  it('normalizes DevEUIs', () => {
    expect(normalizeDevEui('70-B3-D5-7E-D0-05-12-34')).toBe('70b3d57ed0051234');
    expect(normalizeDevEui('70b3d57ed00512')).toBeNull();
    expect(normalizeDevEui(42)).toBeNull();
  });

  it('decodes and encodes Cayenne LPP', () => {
    // Reference vectors from the Cayenne LPP documentation.
    expect(decodeCayenneLpp(Buffer.from('03670110056700ff', 'hex')).fields).toEqual({ temperature_3: 27.2, temperature_5: 25.5 });
    expect(decodeCayenneLpp(Buffer.from('018806765ff2960a0003e8', 'hex')).fields).toEqual({ latitude_1: 42.3519, longitude_1: -87.9094, altitude_1: 10 });
    const b = encodeCayenneLpp([{ ch: 1, type: 'temperature', value: -4.1 }, { ch: 3, type: 'humidity', value: 55.5 }, { ch: 4, type: 'analog_in', value: 3.71 }, { ch: 2, type: 'gps', lat: 10.3105, lon: 123.9784, alt: 12.5 }]);
    expect(decodeCayenneLpp(b).fields).toEqual({ temperature_1: -4.1, humidity_3: 55.5, analog_in_4: 3.71, latitude_2: 10.3105, longitude_2: 123.9784, altitude_2: 12.5 });
    expect(decodeCayenneLpp(Buffer.from('01ff00', 'hex')).error).toMatch(/unknown type/);
    expect(decodeCayenneLpp(Buffer.from('0167', 'hex')).error).toMatch(/truncated/);
  });

  it('maps a The Things Stack uplink: decoded payload flattened, radio metadata, stable message id', () => {
    const at = '2026-12-01T10:00:00.123456789Z';
    const n = fromTtn(ttnUplink({ devEui: EUI, fCnt: 42, receivedAt: at }), 'network');
    expect(n.kind).toBe('uplink');
    if (n.kind !== 'uplink') return;
    expect(n.devEui).toBe('70b3d57ed0051234');
    expect(n.message).toMatchObject({
      message_id: `70b3d57ed0051234-42-${Date.parse(at)}`, timestamp: '2026-12-01T10:00:00.123Z',
      temperature_1: 22.5, gps_2_latitude: 10.3, gps_2_longitude: 123.9, lora_f_cnt: 42, lora_f_port: 1,
      lora_rssi: -97, lora_snr: 6.25, lora_gateways: 2, lora_sf: 9, lora_frequency: 868300000,
    });
    expect(fromTtn(ttnUplink({ devEui: EUI, fCnt: 42, receivedAt: at }), 'network')).toEqual(n); // retries map to the same id
    const noDecoder = fromTtn(ttnUplink({ devEui: EUI, fCnt: 1, receivedAt: at, decoded: null }), 'network');
    expect(noDecoder.kind === 'uplink' && noDecoder.notes[0]).toMatch(/payload formatter/);
  });

  it('decodes Cayenne LPP from TTN when configured, and ignores non-uplink events', () => {
    const frm = encodeCayenneLpp([{ ch: 1, type: 'temperature', value: 19.4 }, { ch: 2, type: 'gps', lat: 10.31, lon: 123.97, alt: 3 }]).toString('base64');
    const n = fromTtn(ttnUplink({ devEui: EUI, fCnt: 7, receivedAt: '2026-12-01T10:00:00Z', frm }), 'cayenne-lpp');
    expect(n.kind === 'uplink' && n.message).toMatchObject({ temperature_1: 19.4, latitude_2: 10.31, longitude_2: 123.97, lora_payload_b64: frm });
    expect(fromTtn({ end_device_ids: { dev_eui: EUI }, join_accept: { session_key_id: 'x' } }, 'network')).toEqual({ kind: 'ignored', reason: 'not an uplink (join_accept)' });
    expect(fromTtn({ uplink_message: { received_at: '2026-12-01T10:00:00Z' } }, 'network').kind).toBe('invalid');
    expect(fromTtn('nope', 'network').kind).toBe('invalid');
  });

  it('maps a ChirpStack uplink and ignores other events', () => {
    const n = fromChirpstack(chirpstackUplink({ devEui: EUI, fCnt: 9, time: '2026-12-01T10:00:01Z' }), 'network', 'up');
    expect(n.kind === 'uplink' && n.message).toMatchObject({ message_id: '3ac7e3c4-4401-4b8d-9386-a5c902f90009', temperature: 22.5, battery: 87, lora_rssi: -57, lora_snr: 10.2, lora_sf: 7, lora_f_port: 2 });
    expect(fromChirpstack({}, 'network', 'join')).toEqual({ kind: 'ignored', reason: 'not an uplink (join)' });
    expect(fromChirpstack(chirpstackUplink({ devEui: 'zz', fCnt: 1, time: '2026-12-01T10:00:01Z' }), 'network', 'up').kind).toBe('invalid');
    const none = fromChirpstack(chirpstackUplink({ devEui: EUI, fCnt: 1, time: '2026-12-01T10:00:01Z' }), 'none', 'up');
    expect(none.kind === 'uplink' && Object.keys(none.message)).not.toContain('temperature');
  });
});
