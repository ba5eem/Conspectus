import { describe, expect, it } from 'vitest';
import { evaluate } from '../../scripts/release-gate.ts';

/** Release gate for security findings (#68): clean, advisory, failing and scanner-unavailable cases. */
const today = new Date('2026-12-07T00:00:00Z');
const cleanNpm = { auditReportVersion: 2, vulnerabilities: {}, metadata: { vulnerabilities: { total: 0 } } };
const cleanTrivy = { SchemaVersion: 2, Results: [{ Target: 'app', Vulnerabilities: null }] };
const npmHigh = { auditReportVersion: 2, metadata: {}, vulnerabilities: {
  fastify: { severity: 'high', fixAvailable: true, via: [{ source: 1, url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', title: 'bad', severity: 'high' }] },
  ws: { severity: 'moderate', via: [{ source: 2, url: 'https://github.com/advisories/GHSA-mmmm-oooo-dddd', severity: 'moderate' }] },
  dep: { severity: 'high', via: ['fastify'] },
} };
const trivyUnfixedCritical = { Results: [{ Target: 'alpine', Vulnerabilities: [{ VulnerabilityID: 'CVE-2026-0001', PkgName: 'libfoo', Severity: 'CRITICAL', FixedVersion: '' }, { VulnerabilityID: 'CVE-2026-0002', PkgName: 'libbar', Severity: 'LOW' }] }] };

describe('release gate', () => {
  it('passes a clean scan', () => {
    expect(evaluate({ npm: cleanNpm, trivy: cleanTrivy }, { exceptions: [] }, today).status).toBe('pass');
  });
  it('ignores advisory (moderate/low) findings', () => {
    const r = evaluate({ npm: { ...npmHigh, vulnerabilities: { ws: npmHigh.vulnerabilities.ws } }, trivy: { Results: [{ Vulnerabilities: [trivyUnfixedCritical.Results[0].Vulnerabilities[1]] }] } }, { exceptions: [] }, today);
    expect(r.status).toBe('pass');
  });
  it('fails on high production dependency findings and on unfixed critical image findings', () => {
    const r = evaluate({ npm: npmHigh, trivy: trivyUnfixedCritical }, { exceptions: [] }, today);
    expect(r.status).toBe('fail');
    expect(r.blocking.map((f) => f.id).sort()).toEqual(['CVE-2026-0001', 'GHSA-aaaa-bbbb-cccc']);
  });
  it('an unexpired documented exception covers a finding; an expired one fails the gate', () => {
    const ok = { id: 'CVE-2026-0001', reason: 'not reachable: libfoo unused by node', owner: 'maintainer', expires: '2027-01-15' };
    const r = evaluate({ npm: cleanNpm, trivy: trivyUnfixedCritical }, { exceptions: [ok] }, today);
    expect(r.status).toBe('pass');
    expect(r.excepted).toHaveLength(1);
    const expired = evaluate({ npm: cleanNpm, trivy: trivyUnfixedCritical }, { exceptions: [{ ...ok, expires: '2026-12-01' }] }, today);
    expect(expired.status).toBe('fail');
    expect(expired.expired).toHaveLength(1);
  });
  it('rejects undocumented or open-ended exceptions', () => {
    expect(evaluate({ npm: cleanNpm, trivy: cleanTrivy }, { exceptions: [{ id: 'X' }] }, today).status).toBe('fail');
    expect(evaluate({ npm: cleanNpm, trivy: cleanTrivy }, { exceptions: [{ id: 'X', reason: 'r', owner: 'o', expires: '2030-01-01' }] }, today).invalid[0]).toMatch(/90 days/);
  });
  it('a missing or failed scanner is an error, never a pass', () => {
    expect(evaluate({ npm: null, trivy: cleanTrivy }, { exceptions: [] }, today).status).toBe('error');
    expect(evaluate({ npm: { error: { code: 'ENOTFOUND', summary: 'registry unreachable' } }, trivy: cleanTrivy }, { exceptions: [] }, today).status).toBe('error');
    expect(evaluate({ npm: cleanNpm, trivy: 'FATAL db download failed' }, { exceptions: [] }, today).status).toBe('error');
  });
});
