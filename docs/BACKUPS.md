# Backups and recovery

Policy (S29, ADR 0037): **only the control plane is backed up. Research data is never backed up beyond its event's lifecycle.** An event's telemetry lives only in that event's own database container and volume, and is destroyed with the event (deletion receipt, SPEC §8). Backing it up would break the promise the receipt makes.

## What a backup contains

A `pg_dump` (custom format) of the control database: accounts, sessions (hashed), events and schedules, members, templates, platform settings, audit log, status samples, feedback, deletion receipts, and **encrypted** event DB credentials. It contains no telemetry, positions, payloads, device tokens or archives.

## How it runs

- `compose.production.yaml` service `backup` (profile `backup`), started by `scripts/backup.sh`.
- Daily at 03:17 UTC (± 10 min) by the `conspectus-backup.timer` systemd unit that `infrastructure/ansible/site.yml` installs.
- Each run writes `control-<UTC timestamp>.dump` to `BACKUP_DIR` (default `/var/backups/conspectus`, owner 999, mode 700). It is written as `.partial`, checked with `pg_restore --list`, then renamed, so a half-written file is never kept as a backup.
- Retention: dumps older than `BACKUP_KEEP_DAYS` (default 14) are deleted at the end of each run.
- Size: the control DB was 75 MB on the development machine after the full test history; expect a few MB per dump in production.

Check it:

```bash
systemctl list-timers conspectus-backup.timer
journalctl -u conspectus-backup.service -n 20
ls -l /var/backups/conspectus
```

## Off-host copy (recommended, owner decision)

A backup on the same disk doesn't survive the loss of the VM. Options, in order of simplicity:

1. **DigitalOcean Spaces** (S3-compatible object storage) with a lifecycle rule (e.g. 30 days), uploading only `BACKUP_DIR` after each run (for example `rclone` in a container, with a Spaces key limited to one bucket). Preferred: it copies only control-plane dumps.
2. **Droplet backups or snapshots.** These capture the whole disk, **including live event volumes**. If you enable them, keep their retention short and say so in the privacy notice; otherwise research data would outlive its deletion receipt.

Until one is chosen, backups are local only. This is listed on the launch checklist.

## Restore drill (no impact on the running stack)

```bash
sh scripts/restore-drill.sh /var/backups/conspectus/control-<timestamp>.dump conspectus/postgis:<version>
```

It restores the dump into a throwaway PostGIS container with **no network**, prints row counts (users, events, audit log, migrations) and removes the container. Run it monthly and after upgrades.

## Real restore (control plane lost or corrupted)

1. Stop the application, keep the database running:
   `docker compose -f compose.production.yaml --env-file .env.production stop api orchestrator traefik`
2. Restore into a fresh database:
   ```bash
   docker compose -f compose.production.yaml --env-file .env.production exec -T postgres \
     sh -c 'dropdb -U conspectus --force conspectus && createdb -U conspectus conspectus'
   docker compose -f compose.production.yaml --env-file .env.production exec -T postgres \
     pg_restore -U conspectus -d conspectus --no-owner < /var/backups/conspectus/control-<timestamp>.dump
   ```
3. Start everything: `docker compose -f compose.production.yaml --env-file .env.production up -d --wait`. Migrations run first and bring an older dump up to date.
4. **Warning — live events after an older restore.** Within about 30 s the orchestrator's reconcile loop keeps the stacks of events the restored database shows as live, and **removes** the containers and volumes of events it doesn't know (created after the dump) or that the dump still shows as `scheduled`, `draft`, `failed` or `destroyed`. That is the same deletion an expiry would do, so their data is gone. If live events matter, stop the orchestrator before step 3 (`up -d --wait --scale orchestrator=0`), export what you need from each event DB container with `pg_dump`, then start it. Removals are audited (`reconcile.orphan_removed`).

The **same `CONSPECTUS_MASTER_KEY`** is required: without it, the restored event credentials can't be decrypted (SECRETS.md).

## Validation

The backup service and the restore drill were run against a local boot of `compose.production.yaml` on 2026-12-03 (see PROGRESS.md, S29). On the Droplet, the backup timer is installed (first run 03:17 UTC); the restore drill there is on the launch checklist. An off-host copy is an owner decision.
