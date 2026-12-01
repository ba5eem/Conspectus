/** Realistic network-server webhook bodies (structure as documented by The Things Stack v3 and ChirpStack v4). */
export function ttnUplink(o: { devEui: string; fCnt: number; receivedAt: string; frm?: string; decoded?: Record<string, unknown> | null }) {
  return {
    end_device_ids: { device_id: 'eui-' + o.devEui.toLowerCase(), application_ids: { application_id: 'coastal-sensors' }, dev_eui: o.devEui.toUpperCase(), join_eui: '0000000000000000', dev_addr: '260B1234' },
    correlation_ids: ['as:up:01HABC'],
    received_at: o.receivedAt,
    uplink_message: {
      session_key_id: 'AYa1b2c3', f_port: 1, f_cnt: o.fCnt, frm_payload: o.frm ?? 'AWcA4QKIAZMrEun+AAH0',
      ...(o.decoded === null ? {} : { decoded_payload: o.decoded ?? { temperature_1: 22.5, gps_2: { latitude: 10.3, longitude: 123.9, altitude: 5 } } }),
      rx_metadata: [
        { gateway_ids: { gateway_id: 'gw-pier', eui: 'B827EBFFFE000001' }, time: o.receivedAt, rssi: -97, channel_rssi: -97, snr: 6.25, uplink_token: 'x' },
        { gateway_ids: { gateway_id: 'gw-hill' }, rssi: -112, channel_rssi: -112, snr: -4.5 },
      ],
      settings: { data_rate: { lora: { bandwidth: 125000, spreading_factor: 9, coding_rate: '4/5' } }, frequency: '868300000', timestamp: 1234 },
      received_at: o.receivedAt, consumed_airtime: '0.164864s',
      network_ids: { net_id: '000013', tenant_id: 'ttn', cluster_id: 'eu1' },
    },
  };
}

export function chirpstackUplink(o: { devEui: string; fCnt: number; time: string; data?: string; object?: Record<string, unknown> | null; dedup?: string }) {
  return {
    deduplicationId: o.dedup ?? `3ac7e3c4-4401-4b8d-9386-a5c902f9${String(o.fCnt).padStart(4, '0')}`,
    time: o.time,
    deviceInfo: { tenantId: 't', tenantName: 'ChirpStack', applicationId: 'a', applicationName: 'buoys', deviceProfileName: 'buoy', deviceName: 'buoy-1', devEui: o.devEui.toLowerCase(), tags: {} },
    devAddr: '00189440', adr: true, dr: 5, fCnt: o.fCnt, fPort: 2, confirmed: false,
    data: o.data ?? 'AWcA4Q==',
    ...(o.object === null ? {} : { object: o.object ?? { temperature: 22.5, battery: 87 } }),
    rxInfo: [{ gatewayId: '0016c001ff10d3f6', uplinkId: 1234, rssi: -57, snr: 10.2, location: {}, context: 'x', crcStatus: 'CRC_OK' }],
    txInfo: { frequency: 868100000, modulation: { lora: { bandwidth: 125000, spreadingFactor: 7, codeRate: 'CR_4_5' } } },
  };
}
