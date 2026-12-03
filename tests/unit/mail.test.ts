import { describe, expect, it } from 'vitest';

describe('mail transport options (S29)', async () => {
  const { mailTransportOptions } = await import('../../apps/api/src/mail.ts');
  const base = { smtpHost: 'smtp.example.test', smtpPort: 587, smtpSecure: false, smtpUser: '', smtpPassword: '' } as any;
  it('development: plain SMTP to Mailpit without credentials', () => {
    const o = mailTransportOptions({ ...base, nodeEnv: 'development' });
    expect(o).toMatchObject({ ignoreTLS: true, requireTLS: false });
    expect('auth' in o).toBe(false);
  });
  it('production: STARTTLS required with verified certificates and credentials when set', () => {
    const o = mailTransportOptions({ ...base, nodeEnv: 'production', smtpUser: 'u', smtpPassword: 'p' });
    expect(o).toMatchObject({ requireTLS: true, ignoreTLS: false, secure: false, tls: { rejectUnauthorized: true }, auth: { user: 'u', pass: 'p' }, disableFileAccess: true, disableUrlAccess: true });
    expect(mailTransportOptions({ ...base, nodeEnv: 'production', smtpSecure: true, smtpPort: 465 })).toMatchObject({ secure: true, requireTLS: false });
  });
});

describe('staging SMTP override (S29b)', async () => {
  const { mailTransportOptions } = await import('../../apps/api/src/mail.ts');
  it('SMTP_REQUIRE_TLS=false (staging Mailpit) behaves like development', () => {
    const o = mailTransportOptions({ smtpHost: 'mailpit', smtpPort: 1025, smtpSecure: false, smtpUser: '', smtpPassword: '', smtpRequireTls: false, nodeEnv: 'production' } as any);
    expect(o).toMatchObject({ requireTLS: false, ignoreTLS: true });
  });
});
