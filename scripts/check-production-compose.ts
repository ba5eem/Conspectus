/**
 * Production compose invariants (S29, ADR 0037). Reads `docker compose config --format json` on stdin:
 *   docker compose -f compose.production.yaml --env-file .env.production.example --profile monitoring --profile backup \
 *     config --format json | docker compose run --rm -T tools node scripts/check-production-compose.ts
 */
const chunks: Buffer[] = [];
for await (const c of process.stdin) chunks.push(c as Buffer);
const cfg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
const problems: string[] = [];
const services: Record<string, any> = cfg.services;

for (const forbidden of ['mailpit', 'test', 'e2e', 'simulator', 'tools', 'k6', 'sdk-python']) {
  if (services[forbidden]) problems.push(`development service "${forbidden}" must not be in production`);
}
for (const [name, s] of Object.entries(services)) {
  const ports: any[] = s.ports ?? [];
  if (name === 'traefik') {
    const published = ports.map((p) => `${p.host_ip ?? ''}:${p.published}`).sort();
    if (published.join(',') !== ':443,:80,:8883') problems.push(`traefik must publish exactly 80, 443 and 8883 (got ${published})`);
  } else if (['prometheus', 'grafana'].includes(name)) {
    if (ports.some((p) => p.host_ip !== '127.0.0.1')) problems.push(`${name} must bind to loopback only`);
  } else if (ports.length) problems.push(`${name} must not publish ports`);
  if (!s.mem_limit) problems.push(`${name} needs a memory limit`);
  if (!s.logging?.options?.['max-size']) problems.push(`${name} needs log rotation`);
  const oneShot = ['migrate', 'backup'].includes(name);
  if (!oneShot && s.restart !== 'unless-stopped') problems.push(`${name} needs restart: unless-stopped`);
  if (!(s.security_opt ?? []).includes('no-new-privileges:true')) problems.push(`${name} needs no-new-privileges`);
  if (/:latest$|^[^:]+$/.test(s.image ?? '')) problems.push(`${name} image must be pinned (got ${s.image})`);
  const mounts: any[] = s.volumes ?? [];
  if (mounts.some((m) => m.source === '/var/run/docker.sock') && name !== 'orchestrator') problems.push(`${name} must not mount the Docker socket`);
  const env: Record<string, string> = s.environment ?? {};
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === 'string' && /dev-only|conspectus-dev|change-me-insecure/i.test(v)) problems.push(`${name}.${k} uses a development default`);
  }
  if (env.NODE_ENV && env.NODE_ENV !== 'production') problems.push(`${name}.NODE_ENV must be production`);
  if (env.SMTP_REQUIRE_TLS === 'false') problems.push(`${name} turns off SMTP TLS`);
  if (env.DEV_FAST_LIFECYCLE === 'true') problems.push(`${name} enables DEV_FAST_LIFECYCLE`);
  if (s.build && s.build.target && s.build.target !== 'runtime') problems.push(`${name} must build the runtime target`);
}
if (services.api?.environment?.TRUSTED_PROXY_HOSTS !== 'traefik') problems.push('api must trust only traefik as a proxy');

if (problems.length) {
  console.error(`compose.production.yaml: ${problems.length} problem(s)\n - ${problems.join('\n - ')}`);
  process.exit(1);
}
console.log(`compose.production.yaml: ${Object.keys(services).length} services, all production invariants hold`);
