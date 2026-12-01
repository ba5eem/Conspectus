import { describe, expect, it } from 'vitest';

const API = process.env.API_URL ?? 'http://api:3000';

describe('stack health', () => {
  it('api reports healthy (control DB + redis reachable)', async () => {
    const res = await fetch(`${API}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
  });
  it('serves the web app', async () => {
    const res = await fetch(`${API}/`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<div id="root">');
  });
  it('mailpit is reachable for dev email', async () => {
    const res = await fetch(`${process.env.MAILPIT_URL ?? 'http://mailpit:8025'}/api/v1/info`);
    expect(res.status).toBe(200);
  });
});
