# Production secrets

How each production secret is created, stored, rotated and what losing it means (S29, ADR 0037). The template is [`.env.production.example`](../.env.production.example); the real file `.env.production` lives only on the server (`chmod 600`, owned by the deploy user) and is never committed. CI runs gitleaks, and `scripts/security-scan.sh` runs a Trivy secret scan.

Generate random values **on the server** (nothing leaves it):

```bash
openssl rand -base64 48   # CONSPECTUS_MASTER_KEY
openssl rand -base64 32   # POSTGRES_PASSWORD
openssl rand -base64 24   # GRAFANA_ADMIN_PASSWORD
```

| Secret | Used for | Rotation | If it leaks | If it's lost |
|---|---|---|---|---|
| `CONSPECTUS_MASTER_KEY` | Encrypts event DB credentials (AES-256-GCM); derives the deletion-receipt Ed25519 key and the orchestrator stats token | Only between events (no event `scheduled`…`post_event`): stop the stack, change it, start. The receipt public key changes, so keep the old public key published alongside (receipts state their `keyId`) | Live event DB passwords can be decrypted by anyone who also has control-DB access; receipts can be forged. Rotate and destroy live events | Live events' databases become unreachable (their credentials can't be decrypted). Store a copy in a password manager or another password manager |
| `POSTGRES_PASSWORD` | Control database (internal network only) | `ALTER USER conspectus PASSWORD …` in the DB, update `.env.production`, restart | Only reachable from the control network; rotate anyway | Reset it inside the postgres container (`psql` as the local superuser) |
| `SMTP_USER` / `SMTP_PASSWORD` | Sign-in codes and notifications | In the provider's console; update and restart `api` | Mail can be sent as Conspectus: revoke at the provider | Nobody can sign in until it's replaced |
| `DO_AUTH_TOKEN` | DNS-01 wildcard certificate issuance and renewal | Create a new token (scope **domain**), `set-secret.sh DO_AUTH_TOKEN`, `up -d traefik`, then delete the old token in the DigitalOcean console | It can edit DNS for **every** domain in the DigitalOcean account (no per-domain scope): revoke it at once. Keep the project in its own DigitalOcean team | Renewals fail; the current certificate stays valid until it expires (Let's Encrypt sends no expiry mail any more: watch the Traefik logs) |
| `GRAFANA_ADMIN_PASSWORD` | Grafana (loopback only) | Change it in Grafana or reset with `grafana cli admin reset-admin-password` | Grafana is only reachable over an SSH tunnel; it holds no research data | Reset as above |
| ACME account key | `acme.json` in `LETSENCRYPT_DIR` (created by Traefik, mode 600) | Delete `acme.json` to re-register | Someone could revoke our certificates | Traefik registers a new account and reissues |
| Backups | `BACKUP_DIR` (owner 999, mode 700) | — | Contain accounts, event metadata, audit log and encrypted event credentials — protect like the master key | See [BACKUPS.md](BACKUPS.md) |

## Rules

- The DigitalOcean DNS token is the broadest secret on the server (every domain in the account). Use a dedicated DigitalOcean team for this project, a scope of **domain** only, and an expiry you'll remember to renew.
- Never pass secrets on the command line (they end up in shell history and `ps`); edit `.env.production` with an editor.
- Never copy `.env.production`, backups or `acme.json` off the server except into a password manager .
- Host access is the real boundary: anyone with root or Docker access on the VM can read every secret (THREAT-MODEL §6). Keep SSH limited to the owner's address (NSG + ufw) and keys only.
