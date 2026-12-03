import type { Config } from '#shared/config.ts';

/**
 * SMTP transport options (S29, ADR 0037). Development talks to Mailpit without TLS or authentication.
 * Production requires TLS: implicit TLS when SMTP_SECURE=true (port 465), otherwise STARTTLS is mandatory
 * (`requireTLS`), certificates are verified, and credentials are used when set. SMTP_REQUIRE_TLS=false exists only
 * for the staging override that talks to an internal Mailpit (compose.staging.yaml).
 */
export function mailTransportOptions(cfg: Config) {
  const prod = cfg.nodeEnv === 'production' && cfg.smtpRequireTls !== false;
  return {
    host: cfg.smtpHost,
    port: cfg.smtpPort,
    secure: cfg.smtpSecure,
    requireTLS: prod && !cfg.smtpSecure,
    ignoreTLS: !prod,
    tls: { rejectUnauthorized: prod, minVersion: 'TLSv1.2' as const },
    ...(cfg.smtpUser ? { auth: { user: cfg.smtpUser, pass: cfg.smtpPassword } } : {}),
    disableFileAccess: true,
    disableUrlAccess: true,
  };
}
