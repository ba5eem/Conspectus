# S8 handoff: complete event archive

Date: 2026-12-01 · Scope: the S8 acceptance criteria in ROADMAP.md · Verified locally and in CI.

## What works

- **Data tab → Complete event archive → Build archive.** The event's worker builds one zip while ingestion and map processing continue. Progress shows ("writing telemetry/telemetry.parquet…").
- When it's done you get the size, file count, expiry time and a SHA-256 of the zip. The download is available for 24 hours.
- **Layout:**

  ```
  README.md  manifest.json  report.pdf
  event-config.json  telemetry-schema.json  schema-history.json  devices.csv  device-groups.json
  telemetry/raw-messages.jsonl  telemetry/telemetry.csv  telemetry/telemetry.xlsx
  telemetry/telemetry.parquet   telemetry/locations.geojson
  geofences.geojson  alerts.json  annotations.json  analytics.json
  charts/*.svg  diagnostics/rejected-payloads.jsonl
  ```

- **Manifest:** every file with bytes, rows and SHA-256; content counts; a completeness cross-check (rows exported in JSONL, CSV, Parquet, Excel and GeoJSON against database counts); notes (snapshot time, test-data handling, bounded rejected store, duplicates); an exclusions list. Credentials are never exported; the tests check every file for tokens and token hashes.
- **Original payloads:** messages are now stored as received (key order and nesting kept) and exported that way in JSONL and Parquet. This also applies to the individual JSONL download.
- **New individual export:** GeoJSON of measured positions.
- **Lifecycle:** download expires after 24 h (410), the newest 2 are kept, the owner can delete one, there's a 512 MiB quota (`ARCHIVE_MAX_MB`), and everything is removed with the event.

## Measurements

`docker compose run --rm test node scripts/measure-archive.ts <messages>` (10 devices, 5 fields):

| Messages | Archive build | Zip size | Worker memory before → peak (limit 128 MiB) |
|---|---|---|---|
| 50,000 | 20 s | 3.4 MiB | 44 → 86 MiB |
| 120,000 | 24 s | 8.0 MiB | 45 → 94 MiB |

## Tests

- `tests/integration/archive.test.ts`: 6 tests. They unzip the download, verify every manifest checksum and size, check the layout, the original payload text (key order), CSV quoting, Parquet read back with `hyparquet` (types and nulls), the Excel sheet rows, GeoJSON, alerts, annotations, analytics, report and diagnostics, and the absence of any credential. They also cover expiry (410), delete, owner-only access and the GeoJSON export.
- The Playwright map test builds and downloads an archive.

## Decision

[ADR 0015](adr/0015-event-archive.md).

## Limitations

- Payloads are preserved as parsed (duplicate keys and number formatting are normalized), not byte-for-byte.
- Excel timestamps are text, and Excel caps at 1,048,575 rows (noted in the manifest when hit).
- Excel and Parquet are only available inside the archive, not as individual downloads.
- Device groups don't exist yet; `device-groups.json` says so.
- Messages stored before this change have no original text; the manifest counts them.
