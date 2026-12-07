import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { api, errorText, fmt, relative } from '../api';

/**
 * Connect devices (S22, ADR 0028): event-specific instructions and snippets, enrollment tokens,
 * QR provisioning codes, recent refused connections and per-device diagnostics. Owner and
 * administrators only (observers never see credentials or tokens).
 */

/** Example payload from the event schema: plausible values, mapped fields first. */
export function examplePayload(schema: any, deviceId = 'device-001'): Record<string, unknown> {
  const out: Record<string, unknown> = { message_id: `${deviceId}-000001`, device_id: deviceId, timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z') };
  const mapping = schema?.mapping ?? {};
  const semantic: Record<string, number> = { latitude: 45.4344, longitude: 12.3388, altitude: 45.2, battery: 87, speed: 3.4, heading: 270, signal: -71 };
  const bySemantic = new Map(Object.entries(mapping).map(([k, f]) => [f as string, k]));
  for (const f of schema?.fields ?? []) {
    const sem = bySemantic.get(f.name);
    if (sem) { out[f.name] = semantic[sem]; continue; }
    switch (f.type) {
      case 'number': out[f.name] = f.min !== undefined && f.max !== undefined ? Math.round(((f.min + f.max) / 2) * 10) / 10 : 21.5; break;
      case 'integer': out[f.name] = f.min ?? 1; break;
      case 'boolean': out[f.name] = false; break;
      case 'timestamp': out[f.name] = out.timestamp; break;
      case 'json': out[f.name] = { example: true }; break;
      default: out[f.name] = f.enum?.[0] ?? 'ok';
    }
  }
  return out;
}

const SNIPPETS = ['cURL', 'Python', 'JavaScript', 'MQTT', 'WebSocket', 'Firmware'] as const;

export function snippet(kind: (typeof SNIPPETS)[number], ev: any, payload: Record<string, unknown>): string {
  const json = JSON.stringify(payload);
  const base = ev.ingestUrl.replace(/\/api\/v1\/telemetry$/, '');
  switch (kind) {
    case 'cURL': return `# Test the token without sending data\ncurl -H "Authorization: Bearer $DEVICE_TOKEN" ${base}/api/v1/ping\n\n# Send a measurement (retry with the same message_id until you get a 200)\ncurl -X POST ${ev.ingestUrl} \\\n  -H "Authorization: Bearer $DEVICE_TOKEN" -H "Content-Type: application/json" \\\n  -d '${json}'`;
    case 'Python': return `# pip install ./sdk/python   (no dependencies; MQTT needs paho-mqtt)\nfrom conspectus import Client\n\nclient = Client("${base}", token=DEVICE_TOKEN, buffer_path="conspectus-buffer.db")\nclient.record(${JSON.stringify(Object.fromEntries(Object.entries(payload).filter(([k]) => !['message_id', 'device_id', 'timestamp'].includes(k))))})  # timestamp + message_id added now\nclient.flush()   # sends buffered data; keeps it on disk until acknowledged`;
    case 'JavaScript': return `// npm install ./sdk/javascript   (Node 18+ or a browser)\nimport { ConspectusClient } from '@conspectus/sdk';\n\nconst client = new ConspectusClient({ baseUrl: '${base}', token: DEVICE_TOKEN, bufferFile: 'conspectus-buffer.json' });\nclient.record(${JSON.stringify(Object.fromEntries(Object.entries(payload).filter(([k]) => !['message_id', 'device_id', 'timestamp'].includes(k))))});\nawait client.flush();`;
    case 'MQTT': return `# QoS 1: PUBACK only after the message is committed; per-message results on the ack topic\nmosquitto_pub -h ${new URL(ev.mqtt.tlsUrl).hostname} -p 8883 --cafile ca.crt -q 1 \\\n  -u ${ev.mqtt.username} -P "$DEVICE_TOKEN" -i ${payload.device_id} \\\n  -t ${ev.mqtt.telemetryTopic.replace('<device_id>', String(payload.device_id))} -m '${json}'\n\nmosquitto_sub -h ${new URL(ev.mqtt.tlsUrl).hostname} -p 8883 --cafile ca.crt -u ${ev.mqtt.username} -P "$DEVICE_TOKEN" \\\n  -i ${payload.device_id}-ack -t ${ev.mqtt.ackTopic.replace('<device_id>', String(payload.device_id))}`;
    case 'WebSocket': return `const ws = new WebSocket('${ev.websocketUrl}');\nws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: DEVICE_TOKEN }));\nws.onmessage = (m) => {\n  const f = JSON.parse(m.data);\n  if (f.type === 'ready') ws.send(JSON.stringify({ type: 'telemetry', ref: 1, messages: [${json}] }));\n  if (f.type === 'ack') console.log('committed:', f.results); // resend anything not acknowledged\n};`;
    case 'Firmware': return `ESP32 (HTTPS + RAM ring buffer): examples/esp32/conspectus_esp32.ino\nArduino-compatible (MQTT, PubSubClient): examples/arduino/conspectus_mqtt.ino\nRaspberry Pi (Python SDK, systemd service, SQLite buffer): examples/raspberry-pi/\nLoRaWAN (The Things Stack, ChirpStack): see the LoRaWAN panel on the Data tab\n\nFirmware examples compile against the documented libraries but have NOT been validated on physical\nhardware by the Conspectus team. The SDKs are tested against a running Conspectus stack in Docker.`;
  }
}

export function ConnectPanel({ ev }: { ev: any }) {
  const [schema, setSchema] = useState<any>(null);
  const [kind, setKind] = useState<(typeof SNIPPETS)[number]>('cURL');
  const [tokens, setTokens] = useState<any[]>([]);
  const [groups, setGroups] = useState<any[]>([]);
  const [failures, setFailures] = useState<any[]>([]);
  const [secret, setSecret] = useState<{ name: string; value: string } | null>(null);
  const [qr, setQr] = useState<{ url: string; expires: string; code: string } | null>(null);
  const [form, setForm] = useState({ name: '', maxDevices: '10', hours: '24', groupId: '' });
  const [msg, setMsg] = useState('');
  const load = () => {
    api.get(`/api/events/${ev.id}/enrollment-tokens`).then((r) => setTokens(r.tokens), () => {});
    api.get(`/api/events/${ev.id}/connectivity`).then((r) => setFailures(r.recentAuthFailures), () => {});
  };
  useEffect(() => {
    api.get(`/api/events/${ev.id}/schema`).then((r) => setSchema(r.schema?.definition ?? null), () => {});
    api.get(`/api/events/${ev.id}/groups`).then((r) => setGroups(r.groups), () => {});
    load();
  }, [ev.id]);

  async function createToken(e: React.FormEvent) {
    e.preventDefault();
    try {
      const r = await api.post(`/api/events/${ev.id}/enrollment-tokens`, { name: form.name, maxDevices: Number(form.maxDevices), expiresInHours: Number(form.hours), ...(form.groupId ? { groupId: form.groupId } : {}) });
      setSecret({ name: r.token.name, value: r.secret }); setForm({ ...form, name: '' }); setMsg(''); load();
    } catch (err) { setMsg(errorText(err)); }
  }
  async function makeQr() {
    try {
      const r = await api.post(`/api/events/${ev.id}/provisioning-codes`, { expiresInMinutes: 30 });
      setQr({ url: await QRCode.toDataURL(JSON.stringify(r.payload), { margin: 1, width: 220, errorCorrectionLevel: 'M' }), expires: r.payload.expires, code: r.payload.code });
      load();
    } catch (err) { setMsg(errorText(err)); }
  }
  const payload = examplePayload(schema);
  const base = ev.ingestUrl.replace(/\/api\/v1\/telemetry$/, '');

  return (
    <section className="card connect" data-testid="connect-panel">
      <div className="row between"><h3>Connect devices</h3>
        <a className="small" href={`/api/events/${ev.id}/openapi.json`} download={`conspectus-${ev.slug}-openapi.json`}>OpenAPI for this event</a></div>
      <table className="kv small"><tbody>
        <tr><th>HTTPS</th><td><code>POST {ev.ingestUrl}</code></td></tr>
        <tr><th>Test</th><td><code>GET {base}/api/v1/ping</code> (authenticates, stores nothing)</td></tr>
        {ev.minReportIntervalSeconds > 0 && <tr><th>Rate</th><td data-testid="connect-interval">One reading per device every {ev.minReportIntervalSeconds} s ({ev.tierLabel}), by measurement time. Devices may buffer readings and upload them later in batches. Readings closer together are refused. <a href="/free">Why these limits</a></td></tr>}
        <tr><th>WebSocket</th><td><code>{ev.websocketUrl}</code></td></tr>
        <tr><th>MQTT</th><td><code>{ev.mqtt.tlsUrl}</code> · user <code>{ev.mqtt.username}</code> · topic <code>{ev.mqtt.telemetryTopic}</code></td></tr>
        <tr><th>Self-enroll</th><td><code>POST {base}/api/v1/enroll</code> with an enrollment token</td></tr>
      </tbody></table>
      <div className="seg" role="tablist" aria-label="Integration examples">{SNIPPETS.map((k) => (
        <button key={k} role="tab" aria-selected={kind === k} className={kind === k ? 'seg-btn active' : 'seg-btn'} onClick={() => setKind(k)}>{k}</button>))}</div>
      <pre className="mono small snippet" data-testid="snippet" tabIndex={0} role="region" aria-label="Connection code example">{snippet(kind, ev, payload)}</pre>
      <p className="muted small">A <strong>200</strong> (or MQTT PUBACK, or WebSocket <code>ack</code>) means the data is committed. Keep unacknowledged messages and resend them with the same <code>message_id</code>; duplicates are reported, never stored twice. Conspectus can't recover data a device never recorded.</p>

      <div className="grid-2 tight">
        <div>
          <h4>Enrollment tokens</h4>
          <p className="muted small">Let devices register themselves (each gets its own credential). Limited by count and expiry; revoke any time.</p>
          <form className="form compact" onSubmit={createToken} data-testid="enroll-form">
            <div className="row">
              <label>Name<input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Buoy batch" /></label>
              <label>Devices<input type="number" min={1} max={100} value={form.maxDevices} onChange={(e) => setForm({ ...form, maxDevices: e.target.value })} /></label>
              <label>Valid (h)<input type="number" min={0.25} step="0.25" max={240} value={form.hours} onChange={(e) => setForm({ ...form, hours: e.target.value })} /></label>
              {groups.length > 0 && <label>Group<select value={form.groupId} onChange={(e) => setForm({ ...form, groupId: e.target.value })}><option value="">None</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></label>}
            </div>
            <button>Create token</button>
          </form>
          {secret && <p className="notice small" data-testid="enroll-secret">Token for <strong>{secret.name}</strong> (shown once): <code className="select-all">{secret.value}</code></p>}
          <ul className="recent small">{tokens.map((t) => (
            <li key={t.id} className={t.usable ? '' : 'muted'}><strong>{t.name}</strong> <code>{t.prefix}…</code> · {t.used}/{t.maxDevices} used · {t.revokedAt ? 'revoked' : new Date(t.expiresAt) < new Date() ? 'expired' : `expires ${relative(t.expiresAt)}`}{t.purpose === 'provisioning' ? ' · QR' : ''}
              {t.usable && <button className="ghost small-btn" onClick={async () => { await api.post(`/api/events/${ev.id}/enrollment-tokens/${t.id}/revoke`, {}); load(); }}>Revoke</button>}</li>))}
            {tokens.length === 0 && <li className="muted">None yet.</li>}</ul>
        </div>
        <div>
          <h4>QR provisioning</h4>
          <p className="muted small">A single-device code valid for 30 minutes, plus this event's endpoints. Scanning it never reveals a long-lived device token.</p>
          <button className="ghost" onClick={makeQr} data-testid="make-qr">Generate QR code</button>
          {qr && <figure className="qr" data-testid="qr"><img src={qr.url} alt="Provisioning QR code" width={220} height={220} /><figcaption className="small muted">Expires {fmt(qr.expires, ev.timezone)} · code <code>{qr.code.slice(0, 8)}…</code></figcaption></figure>}
          <h4>Refused connections</h4>
          <ul className="recent small" data-testid="auth-failures">{failures.slice(0, 8).map((f, i) => <li key={i}><span className="badge">{f.protocol}</span> {f.reason.replace('_', ' ')}{f.deviceId ? ` (${f.deviceId})` : ''} <span className="muted">{relative(f.at)}</span></li>)}
            {failures.length === 0 && <li className="muted">None recorded.</li>}</ul>
        </div>
      </div>
      {msg && <p className="error small">{msg}</p>}
    </section>
  );
}

/** Per-device connection diagnostics (S22). */
export function DeviceDiagnostics({ ev, deviceId, onClose }: { ev: any; deviceId: string; onClose: () => void }) {
  const [d, setD] = useState<any>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    const load = () => api.get(`/api/events/${ev.id}/devices/${encodeURIComponent(deviceId)}/connectivity`).then(setD, (e) => setErr(errorText(e)));
    load(); const t = setInterval(load, 5000); return () => clearInterval(t);
  }, [ev.id, deviceId]);
  return (
    <div className="card diag" data-testid="device-diagnostics">
      <div className="row between"><h4>Connection: {deviceId}</h4><button className="ghost small-btn" onClick={onClose} aria-label="Close diagnostics">×</button></div>
      {err && <p className="error small">{err}</p>}
      {d && <>
        <table className="kv small"><tbody>
          <tr><th>Last accepted</th><td>{d.lastAccepted ? `${relative(d.lastAccepted.receivedAt)} (measured ${fmt(d.lastAccepted.measuredAt, ev.timezone)})` : 'never'}</td></tr>
          <tr><th>Last 10 min</th><td>{d.messagesLast10Min} messages · {d.lateCount} late of {d.messageCount}</td></tr>
          <tr><th>Protocols</th><td>{Object.entries(d.lastSuccessByProtocol).filter(([, v]) => v).map(([k, v]) => `${k} ${relative(v as string)}`).join(' · ') || 'no successful connection yet'}</td></tr>
          <tr><th>Last refusal</th><td>{d.lastFailure ? `${d.lastFailure.reason.replace('_', ' ')} via ${d.lastFailure.protocol}, ${relative(d.lastFailure.at)}` : 'none'}</td></tr>
        </tbody></table>
        {d.hints.length > 0 && <ul className="small hints">{d.hints.map((h: string) => <li key={h}>{h}</li>)}</ul>}
        {d.recentRejected.length > 0 && <><h4>Rejected messages</h4><ul className="small recent">{d.recentRejected.map((r: any, i: number) => <li key={i}><span className="error">{r.errors.join('; ')}</span> <span className="muted">{relative(r.receivedAt)}</span></li>)}</ul></>}
      </>}
    </div>
  );
}
