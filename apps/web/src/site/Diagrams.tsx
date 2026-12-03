import type { ReactNode } from 'react';

/**
 * Theme-aware architecture figures (S32). Drawn from what the code does (compose.yaml, the orchestrator's
 * specs, ingest-core); colours come from the design tokens so they follow light and dark themes.
 */
type Tone = 'control' | 'event' | 'edge' | 'ext' | 'data';
const TONE: Record<Tone, { fill: string; stroke: string }> = {
  control: { fill: 'var(--panel)', stroke: 'var(--accent)' },
  event: { fill: 'var(--panel)', stroke: 'var(--brass)' },
  edge: { fill: 'var(--panel)', stroke: 'var(--info)' },
  ext: { fill: 'var(--panel-2)', stroke: 'var(--border-strong)' },
  data: { fill: 'var(--panel)', stroke: 'var(--violet)' },
};

function Box({ x, y, w, h, title, sub, tone = 'control', db }: { x: number; y: number; w: number; h: number; title: string; sub?: string; tone?: Tone; db?: boolean }) {
  const t = TONE[tone];
  return (
    <g>
      {db
        ? <><path d={`M${x} ${y + 7} v${h - 14} a${w / 2} 7 0 0 0 ${w} 0 v${-(h - 14)}`} fill={t.fill} stroke={t.stroke} strokeWidth="1.5" />
          <ellipse cx={x + w / 2} cy={y + 7} rx={w / 2} ry="7" fill={t.fill} stroke={t.stroke} strokeWidth="1.5" /></>
        : <rect x={x} y={y} width={w} height={h} rx="5" fill={t.fill} stroke={t.stroke} strokeWidth="1.5" />}
      <text x={x + w / 2} y={y + (sub ? h / 2 + (db ? 3 : -2) : h / 2 + 4 + (db ? 4 : 0))} textAnchor="middle" fontSize="12.5" fontWeight="600" fill="var(--text)">{title}</text>
      {sub && <text x={x + w / 2} y={y + h / 2 + (db ? 18 : 13)} textAnchor="middle" fontSize="10" fill="var(--muted)" fontFamily="var(--font-mono)">{sub}</text>}
    </g>
  );
}

function Group({ x, y, w, h, label, tone = 'control', dashed }: { x: number; y: number; w: number; h: number; label: string; tone?: Tone; dashed?: boolean }) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx="8" fill="none" stroke={TONE[tone].stroke} strokeOpacity=".55" strokeDasharray={dashed ? '6 4' : undefined} />
      <text x={x + 10} y={y + 16} fontSize="9.5" letterSpacing="1.2" fill={TONE[tone].stroke} fontFamily="var(--font-mono)">{label.toUpperCase()}</text>
    </g>
  );
}

function Arrow({ d, label, lx, ly, dashed, anchor = 'middle' }: { d: string; label?: string; lx?: number; ly?: number; dashed?: boolean; anchor?: 'start' | 'middle' | 'end' }) {
  return (
    <g>
      <path d={d} fill="none" stroke="var(--muted)" strokeWidth="1.4" strokeDasharray={dashed ? '4 4' : undefined} markerEnd="url(#cx-arrow)" />
      {label && <text x={lx} y={ly} textAnchor={anchor} fontSize="10" fill="var(--muted)">{label}</text>}
    </g>
  );
}

function Svg({ w, h, label, children }: { w: number; h: number; label: string; children: ReactNode }) {
  return (
    <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={label} className="site-svg" fontFamily="var(--font-sans)">
      <defs>
        <marker id="cx-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0 L10 5 L0 10 z" fill="var(--muted)" />
        </marker>
      </defs>
      {children}
    </svg>
  );
}

export function Figure({ caption, children, wide }: { caption: ReactNode; children: ReactNode; wide?: boolean }) {
  return <figure className={`site-figure${wide ? ' wide' : ''}`}><div className="site-figure-scroll">{children}</div><figcaption className="small muted">{caption}</figcaption></figure>;
}

/** System architecture: edge, control plane, per-event stacks, and the single Docker socket holder. */
export function ArchitectureDiagram() {
  return (
    <Svg w={920} h={470} label="Architecture: devices and browsers reach Traefik over TLS; Traefik forwards to the API on the control network. The API uses the control Postgres and Valkey and joins each event's internal network to reach its PostGIS database. The orchestrator is the only service with the Docker socket and creates and destroys event stacks. Each event stack has its own PostGIS, worker, network and volume, with no egress.">
      <Box x={20} y={40} w={150} h={52} title="Field devices" sub="REST · WSS · MQTTS" tone="ext" />
      <Box x={20} y={110} w={150} h={52} title="LoRaWAN servers" sub="TTN · ChirpStack" tone="ext" />
      <Box x={20} y={180} w={150} h={52} title="Researchers" sub="browser · PWA" tone="ext" />
      <Group x={200} y={20} w={700} h={430} label="One Docker host" tone="ext" dashed />
      <Box x={225} y={100} w={130} h={70} title="Traefik" sub="TLS · wildcard cert" tone="edge" />
      <Arrow d="M170 66 C 195 66, 200 120, 222 125" />
      <Arrow d="M170 136 L222 136" />
      <Arrow d="M170 206 C 195 206, 200 150, 222 146" />
      <Group x={380} y={45} w={300} h={210} label="Control plane network" />
      <Box x={400} y={75} w={260} h={62} title="API · Fastify" sub="ingest-core · MQTT broker · live push · SPA" />
      <Box x={400} y={165} w={120} h={70} title="Control DB" sub="Postgres" db />
      <Box x={540} y={165} w={120} h={70} title="Valkey" sub="limits · wake-ups" db />
      <Arrow d="M355 135 L397 110" label="HTTPS · :8883" lx={372} ly={88} />
      <Arrow d="M460 137 L460 162" />
      <Arrow d="M600 137 L600 162" />
      <Box x={710} y={75} w={170} h={62} title="Orchestrator" sub="leases · reconcile" />
      <Box x={735} y={185} w={120} h={46} title="Docker Engine" sub="socket" tone="ext" />
      <Arrow d="M795 137 L795 182" label="only socket holder" lx={803} ly={165} anchor="start" />
      <Arrow d="M710 112 C 690 160, 670 190, 662 195" label="desired state" lx={714} ly={152} anchor="start" dashed />
      <Group x={240} y={290} w={300} h={140} label="Event A · internal network, no egress" tone="event" />
      <Box x={262} y={322} w={120} h={86} title="PostGIS" sub="own volume" tone="event" db />
      <Box x={400} y={340} w={120} h={52} title="Worker" sub="alerts · jobs" tone="event" />
      <Group x={570} y={290} w={300} h={140} label="Event B · internal network, no egress" tone="event" />
      <Box x={592} y={322} w={120} h={86} title="PostGIS" sub="own volume" tone="event" db />
      <Box x={730} y={340} w={120} h={52} title="Worker" sub="alerts · jobs" tone="event" />
      <Arrow d="M397 366 L384 366" />
      <Arrow d="M727 366 L714 366" />
      <Arrow d="M470 255 C 440 280, 330 290, 322 318" label="attached per event" lx={420} ly={274} />
      <Arrow d="M530 255 C 560 280, 640 290, 652 318" />
      <Arrow d="M795 231 C 820 260, 840 275, 840 290" dashed label="creates · destroys" lx={812} ly={262} anchor="end" />
    </Svg>
  );
}

/** Event lifecycle as a horizontal state flow with the side exits. */
export function LifecycleDiagram() {
  const states: [string, string][] = [['scheduled', 'reserved'], ['provisioning', 'stack created'], ['preflight', 'test data'], ['active', 'live'], ['post_event', 'analysis'], ['destroying', 'verify'], ['destroyed', 'signed receipt']];
  const w = 112, gap = 16;
  return (
    <Svg w={states.length * (w + gap) + 10} h={170} label="Event lifecycle: scheduled, provisioning, preflight, active, post event, destroying, destroyed. Owners can destroy early; failed provisioning goes to failed, then destroying.">
      {states.map(([s, sub], i) => {
        const x = 10 + i * (w + gap);
        const tone: Tone = s === 'destroyed' || s === 'destroying' ? 'data' : s === 'active' ? 'control' : 'event';
        return (
          <g key={s}>
            <Box x={x} y={40} w={w} h={54} title={s} sub={sub} tone={tone} />
            {i < states.length - 1 && <Arrow d={`M${x + w} 67 L${x + w + gap - 2} 67`} />}
          </g>
        );
      })}
      <Arrow d={`M${10 + 3 * (w + gap) + w / 2} 94 C ${10 + 3 * (w + gap) + w / 2} 140, ${10 + 5 * (w + gap) + w / 2} 140, ${10 + 5 * (w + gap) + w / 2} 97`} label="owner destroys early" lx={10 + 4 * (w + gap) + w / 2} ly={150} dashed />
      <Arrow d={`M${10 + 1 * (w + gap) + w / 2} 40 C ${10 + 1 * (w + gap) + w / 2} 8, ${10 + 5 * (w + gap) + w / 2} 8, ${10 + 5 * (w + gap) + w / 2} 37`} label="failed → operator retry or removal" lx={10 + 3 * (w + gap) + w / 2} ly={33} dashed />
    </Svg>
  );
}

/** Durable acknowledgement and live push: the path of one reading. */
export function IngestionFlow() {
  return (
    <Svg w={920} h={300} label="Data flow of one reading: the device sends it over REST, WebSocket, MQTT or a LoRaWAN webhook; Traefik terminates TLS; the API authenticates the device token, validates against the schema, and commits to the event database; only then is the acknowledgement sent. A statement trigger notifies the API, which pushes a throttled snapshot to dashboards. The worker normalizes positions and evaluates alerts.">
      <Box x={10} y={40} w={130} h={56} title="Device" sub="buffer until ack" tone="ext" />
      <Box x={175} y={40} w={120} h={56} title="Traefik" sub="TLS 1.2+" tone="edge" />
      <Box x={330} y={20} w={250} h={96} title="" tone="control" />
      <text x={455} y={42} textAnchor="middle" fontSize="12.5" fontWeight="600" fill="var(--text)">ingest-core (one path for all protocols)</text>
      {['1 token → device', '2 limits · window', '3 schema validate', '4 dedupe message_id'].map((t, i) => (
        <text key={t} x={345 + (i % 2) * 120} y={66 + Math.floor(i / 2) * 20} fontSize="10.5" fill="var(--muted)" fontFamily="var(--font-mono)">{t}</text>
      ))}
      <Box x={620} y={30} w={130} h={76} title="Event PostGIS" sub="COMMIT" tone="event" db />
      <Arrow d="M140 60 L172 60" label="send" lx={156} ly={52} />
      <Arrow d="M295 60 L327 60" />
      <Arrow d="M580 60 L617 60" label="insert" lx={598} ly={52} />
      <Arrow d="M617 82 C 480 140, 260 140, 142 82" label="5 acknowledgement only after commit: HTTP 200 · ack frame · PUBACK" lx={380} ly={150} />
      <Box x={790} y={40} w={120} h={56} title="Worker" sub="positions · alerts" tone="event" />
      <Arrow d="M750 68 L787 68" />
      <Box x={620} y={200} w={130} h={56} title="NOTIFY" sub="statement trigger" tone="event" />
      <Box x={420} y={200} w={150} h={56} title="API live push" sub="≤ 1 snapshot/s" />
      <Box x={210} y={200} w={160} h={56} title="Dashboards" sub="MapLibre · alerts" tone="ext" />
      <Arrow d="M685 109 L685 197" />
      <Arrow d="M617 228 L573 228" />
      <Arrow d="M417 228 L373 228" label="WebSocket" lx={395} ly={220} />
    </Svg>
  );
}

/** What an event gets, and what it cannot reach. */
export function IsolationDiagram() {
  return (
    <Svg w={860} h={250} label="Isolation: each event has its own database container, credentials, volume, worker and internal network. The event networks have no internet egress and no route to each other or to the control plane services. Only the API joins event networks; only the orchestrator holds the Docker socket.">
      {[0, 1].map((k) => {
        const x = 20 + k * 300;
        return (
          <g key={k}>
            <Group x={x} y={20} w={270} h={200} label={`Event ${k === 0 ? 'A' : 'B'}`} tone="event" />
            <Box x={x + 20} y={50} w={110} h={80} title="PostGIS" sub="own credentials" tone="event" db />
            <Box x={x + 145} y={50} w={105} h={48} title="Worker" sub="unprivileged" tone="event" />
            <Box x={x + 145} y={110} w={105} h={40} title="Volume" tone="event" />
            <text x={x + 20} y={170} fontSize="10.5" fill="var(--muted)">internal network · no egress</text>
            <text x={x + 20} y={188} fontSize="10.5" fill="var(--muted)">device tokens hashed in this DB</text>
            <text x={x + 20} y={206} fontSize="10.5" fill="var(--muted)">memory, CPU and PID limits</text>
          </g>
        );
      })}
      <line x1="305" y1="40" x2="305" y2="210" stroke="var(--danger)" strokeWidth="2" strokeDasharray="5 4" />
      <text x="305" y="236" textAnchor="middle" fontSize="10.5" fill="var(--danger)">no route between events</text>
      <Box x={650} y={40} w={190} h={60} title="API" sub="joins each event network" />
      <Box x={650} y={130} w={190} h={60} title="Orchestrator" sub="only Docker socket holder" />
      <Arrow d="M647 70 C 620 70, 610 90, 592 90" />
      <text x="745" y="215" textAnchor="middle" fontSize="10.5" fill="var(--muted)">no user input reaches Docker options</text>
    </Svg>
  );
}

/** Production deployment on one Droplet. */
export function DeploymentDiagram() {
  return (
    <Svg w={880} h={250} label="Deployment: the conspectus subdomain is delegated from the parent domain's DNS to DigitalOcean DNS. Let's Encrypt issues a wildcard certificate through DNS-01. One Droplet behind a host firewall runs the production compose stack built on the server. Mail goes out through Resend. Only the control-plane database is backed up daily; research data is never backed up.">
      <Box x={10} y={30} w={170} h={56} title="Parent DNS" sub="NS → subdomain only" tone="ext" />
      <Box x={10} y={120} w={170} h={56} title="DigitalOcean DNS" sub="apex + wildcard" tone="edge" />
      <Arrow d="M95 86 L95 117" />
      <Box x={10} y={190} w={170} h={46} title="Let's Encrypt" sub="DNS-01 wildcard" tone="ext" />
      <Arrow d="M95 190 L95 179" />
      <Group x={220} y={15} w={460} h={225} label="Droplet · 1 vCPU · 2 GiB (production)" tone="edge" />
      <Box x={240} y={45} w={130} h={50} title="Host firewall" sub="80 · 443 · 8883" tone="edge" />
      <Box x={390} y={45} w={270} h={50} title="Production compose" sub="runtime image · limits · non-root" />
      <Box x={240} y={115} w={200} h={50} title="Control plane" sub="API · orchestrator · DB" />
      <Box x={460} y={115} w={200} h={50} title="Event stacks" sub="created on schedule" tone="event" />
      <Box x={240} y={180} w={420} h={44} title="Daily control-plane backup" sub="research data is never backed up" tone="data" />
      <Arrow d="M182 148 L237 70" />
      <Box x={720} y={45} w={150} h={50} title="Resend" sub="SMTP · sign-in codes" tone="ext" />
      <Arrow d="M660 70 L717 70" />
      <Box x={720} y={130} w={150} h={50} title="OpenFreeMap" sub="basemap tiles (browser)" tone="ext" />
    </Svg>
  );
}

/** Capacity: how admission reserves the whole lifecycle window. */
export function CapacityTimeline() {
  return (
    <Svg w={860} h={150} label="Capacity reservation: an event reserves capacity for its whole lifecycle, from preflight start through post-event analysis. A second event is admitted only if the overlapping windows fit within the configured concurrent event limit.">
      {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => <line key={i} x1={40 + i * 76} y1={20} x2={40 + i * 76} y2={130} stroke="var(--border)" />)}
      <text x={40} y={145} fontSize="10" fill="var(--muted)" fontFamily="var(--font-mono)">day 0</text>
      <text x={800} y={145} fontSize="10" fill="var(--muted)" fontFamily="var(--font-mono)" textAnchor="end">day 10</text>
      <rect x={60} y={32} width={150} height={26} rx="4" fill="var(--brass)" fillOpacity=".25" stroke="var(--brass)" />
      <rect x={210} y={32} width={228} height={26} rx="4" fill="var(--accent)" fillOpacity=".25" stroke="var(--accent)" />
      <rect x={438} y={32} width={152} height={26} rx="4" fill="var(--violet)" fillOpacity=".22" stroke="var(--violet)" />
      <text x={135} y={49} fontSize="10.5" textAnchor="middle" fill="var(--text)">preflight</text>
      <text x={324} y={49} fontSize="10.5" textAnchor="middle" fill="var(--text)">live (≤ 3 days)</text>
      <text x={514} y={49} fontSize="10.5" textAnchor="middle" fill="var(--text)">analysis (48 h)</text>
      <text x={600} y={49} fontSize="10.5" fill="var(--muted)">Event A reserves the whole window</text>
      <rect x={480} y={80} width={110} height={26} rx="4" fill="var(--panel-2)" stroke="var(--danger)" strokeDasharray="4 3" />
      <text x={535} y={97} fontSize="10.5" textAnchor="middle" fill="var(--danger)">overlap → waitlist</text>
      <rect x={600} y={80} width={190} height={26} rx="4" fill="var(--accent)" fillOpacity=".15" stroke="var(--accent)" />
      <text x={695} y={97} fontSize="10.5" textAnchor="middle" fill="var(--text)">Event B admitted when free</text>
    </Svg>
  );
}
