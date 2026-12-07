/**
 * Release gate for security findings (#68, ADR 0043). Reads the JSON reports written by
 * scripts/security-scan.sh and fails on verified HIGH/CRITICAL findings in production dependencies or the
 * runtime image (fixed or not) unless an unexpired, documented exception covers them.
 *   node scripts/release-gate.ts --npm <npm-audit-prod.json> --trivy <trivy-runtime.json> [--exceptions security/exceptions.json]
 * Exit codes: 0 clean (or only excepted findings), 1 findings or expired exceptions, 2 a scanner report is
 * missing or unreadable (a scanner error is never treated as a clean result).
 */
import { readFileSync } from 'node:fs';

export type Severity = 'HIGH' | 'CRITICAL';
export interface Finding { source: 'npm' | 'image'; id: string; pkg: string; severity: Severity; fixed: string | null; title: string }
export interface Exception { id: string; package?: string; reason: string; owner: string; expires: string }
export interface GateResult { status: 'pass' | 'fail' | 'error'; blocking: Finding[]; excepted: Finding[]; expired: Exception[]; invalid: string[]; errors: string[] }

const SEV = new Set(['HIGH', 'CRITICAL']);
const MAX_EXCEPTION_DAYS = 90;

/** npm audit --json (npm 7+). Returns null when the report is an error or not an audit report. */
export function npmFindings(report: any): Finding[] | null {
  if (!report || typeof report !== 'object' || report.error || typeof report.vulnerabilities !== 'object' || !report.metadata) return null;
  const out: Finding[] = [];
  for (const [name, v] of Object.entries<any>(report.vulnerabilities)) {
    for (const via of v.via ?? []) {
      if (typeof via !== 'object') continue; // transitive pointer; the advisory is listed under its own package
      const sev = String(via.severity ?? '').toUpperCase();
      if (!SEV.has(sev)) continue;
      const id = String(via.url ?? '').match(/GHSA-[\w-]+/)?.[0] ?? `npm-${via.source}`;
      out.push({ source: 'npm', id, pkg: name, severity: sev as Severity, fixed: v.fixAvailable ? 'available' : null, title: String(via.title ?? '') });
    }
  }
  return out;
}

/** trivy image --format json. Returns null when it isn't a Trivy report. */
export function trivyFindings(report: any): Finding[] | null {
  if (!report || typeof report !== 'object' || !('Results' in report) || (report.Results !== null && !Array.isArray(report.Results))) return null;
  const out: Finding[] = [];
  for (const r of report.Results ?? []) {
    for (const v of r.Vulnerabilities ?? []) {
      if (!SEV.has(v.Severity)) continue;
      out.push({ source: 'image', id: v.VulnerabilityID, pkg: v.PkgName, severity: v.Severity, fixed: v.FixedVersion || null, title: String(v.Title ?? '') });
    }
  }
  return out;
}

export function validateExceptions(list: any, today: Date): { valid: Exception[]; expired: Exception[]; invalid: string[] } {
  const valid: Exception[] = [], expired: Exception[] = [], invalid: string[] = [];
  const day = today.toISOString().slice(0, 10);
  const max = new Date(today.getTime() + MAX_EXCEPTION_DAYS * 86400_000).toISOString().slice(0, 10);
  for (const [i, e] of (Array.isArray(list) ? list : []).entries()) {
    if (!e?.id || !e?.reason || !e?.owner || !/^\d{4}-\d{2}-\d{2}$/.test(e?.expires ?? '')) { invalid.push(`exception ${i + 1}: needs id, reason, owner and expires (YYYY-MM-DD)`); continue; }
    if (e.expires > max) { invalid.push(`exception ${e.id}: expires more than ${MAX_EXCEPTION_DAYS} days ahead`); continue; }
    if (e.expires < day) expired.push(e); else valid.push(e);
  }
  return { valid, expired, invalid };
}

export function evaluate(reports: { npm: unknown; trivy: unknown }, exceptions: unknown, today = new Date()): GateResult {
  const errors: string[] = [];
  const npm = npmFindings(reports.npm);
  if (npm === null) errors.push('npm audit report missing or not an audit result (scanner error)');
  const img = trivyFindings(reports.trivy);
  if (img === null) errors.push('Trivy report missing or not a scan result (scanner error)');
  const ex = validateExceptions((exceptions as any)?.exceptions, today);
  const all = [...(npm ?? []), ...(img ?? [])];
  const covered = (f: Finding) => ex.valid.some((e) => e.id === f.id && (!e.package || e.package === f.pkg));
  const blocking = all.filter((f) => !covered(f));
  const excepted = all.filter(covered);
  const status = errors.length ? 'error' : blocking.length || ex.expired.length || ex.invalid.length ? 'fail' : 'pass';
  return { status, blocking, excepted, expired: ex.expired, invalid: ex.invalid, errors };
}

function readJson(path: string | undefined): unknown {
  if (!path) return null;
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; }
}

if (import.meta.main) {
  const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  const r = evaluate({ npm: readJson(arg('--npm')), trivy: readJson(arg('--trivy')) }, readJson(arg('--exceptions') ?? 'security/exceptions.json') ?? { exceptions: [] });
  for (const e of r.errors) console.log(`ERROR    ${e}`);
  for (const f of r.blocking) console.log(`BLOCKING ${f.severity} ${f.source} ${f.pkg} ${f.id}${f.fixed ? ` (fix: ${f.fixed})` : ' (no fix yet)'} ${f.title}`);
  for (const f of r.excepted) console.log(`EXCEPTED ${f.severity} ${f.source} ${f.pkg} ${f.id}`);
  for (const e of r.expired) console.log(`EXPIRED  exception ${e.id} (expired ${e.expires}; owner ${e.owner})`);
  for (const m of r.invalid) console.log(`INVALID  ${m}`);
  console.log(`release gate: ${r.status.toUpperCase()} (${r.blocking.length} blocking, ${r.excepted.length} excepted)`);
  process.exit(r.status === 'pass' ? 0 : r.status === 'fail' ? 1 : 2);
}
