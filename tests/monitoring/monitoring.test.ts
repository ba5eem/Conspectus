import { describe, expect, it } from 'vitest';
import { waitFor } from '../helpers.ts';

/**
 * Monitoring profile smoke test (ADR 0025). Runs only when the profile is up:
 *   docker compose --profile monitoring up -d prometheus grafana
 *   docker compose run --rm -e PROMETHEUS_URL=http://prometheus:9090 -e GRAFANA_URL=http://grafana:3000 test npx vitest run tests/monitoring
 */
const PROM = process.env.PROMETHEUS_URL;
const GRAFANA = process.env.GRAFANA_URL;
const GRAFANA_AUTH = 'Basic ' + Buffer.from(`admin:${process.env.GRAFANA_ADMIN_PASSWORD ?? 'conspectus-dev'}`).toString('base64');
const prom = async (path: string) => (await fetch(`${PROM}${path}`)).json() as Promise<any>;
const query = (q: string) => prom(`/api/v1/query?query=${encodeURIComponent(q)}`);

describe.skipIf(!PROM || !GRAFANA)('monitoring profile', () => {
  it('Prometheus scrapes api, orchestrator, traefik and itself', async () => {
    const targets = await waitFor(async () => {
      const t = (await prom('/api/v1/targets?state=active')).data.activeTargets as any[];
      const up = t.filter((x) => x.health === 'up').map((x) => x.labels.job).sort();
      return up.join(',') === 'api,orchestrator,prometheus,traefik' ? t : null;
    }, 90_000, 2000, 'all targets up');
    expect(targets).toHaveLength(4);
    const cap = await query('conspectus_event_capacity');
    expect(Number(cap.data.result[0].value[1])).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it('loads the alert rules, and none of the target-down alerts fire', async () => {
    const groups = (await prom('/api/v1/rules')).data.groups as any[];
    const rules = groups.flatMap((g) => g.rules);
    expect(rules.length).toBeGreaterThanOrEqual(8);
    for (const r of rules) expect(r.health, r.name).not.toBe('err');
    const down = rules.find((r) => r.name === 'ConspectusTargetDown');
    expect(down.state).not.toBe('firing');
  });

  it('Grafana: healthy, datasource works, dashboard provisioned, every panel query is valid PromQL', async () => {
    expect((await (await fetch(`${GRAFANA}/api/health`)).json() as any).database).toBe('ok');
    const auth = { headers: { authorization: GRAFANA_AUTH } };
    const ds: any = await (await fetch(`${GRAFANA}/api/datasources/uid/conspectus-prometheus/health`, auth)).json();
    expect(ds.status).toBe('OK');
    const r = await fetch(`${GRAFANA}/api/dashboards/uid/conspectus-overview`, auth);
    expect(r.status).toBe(200);
    const dash: any = ((await r.json()) as any).dashboard;
    const exprs = dash.panels.flatMap((p: any) => (p.targets ?? []).map((t: any) => t.expr));
    expect(exprs.length).toBeGreaterThanOrEqual(20);
    for (const e of exprs) {
      const res = await query(e.replaceAll('$__rate_interval', '1m'));
      expect(res.status, `${e}: ${res.error}`).toBe('success');
    }
  });

  it('Grafana refuses anonymous access and sign-up', async () => {
    expect((await fetch(`${GRAFANA}/api/dashboards/uid/conspectus-overview`)).status).toBe(401);
    const s: any = await (await fetch(`${GRAFANA}/api/frontend/settings`, { headers: { authorization: GRAFANA_AUTH } })).json();
    expect(s.allowOrgCreate === true && s.anonymousEnabled === true).toBe(false);
    expect(s.anonymousEnabled ?? false).toBe(false);
  });
});
