# ADR 0015: Event archive streamed by the event worker into chunked, event-owned storage

Status: accepted (2026-12-01)

## Context
§17 asks for a complete downloadable archive with no vendor lock-in: raw JSON Lines, CSV, Excel (since removed, ADR 0035), GeoJSON, Parquet and PDF, plus configuration, schema history, devices, groups, geofences, alerts, annotations, analytics, charts and a manifest with checksums. The archive must:
- preserve original payloads and keep rejected payloads separately identified
- exclude credentials
- be generated without loading whole datasets into memory
- have download expiry, quotas and cleanup
- not compromise ingestion or survive event destruction
- live in event-owned temporary storage, never in shared host directories

## Decision
- **Who builds it:** the event's worker, on a **separate 2-connection pool** and in the background of its loop, so telemetry processing continues while an archive builds (ADRs 0013 and 0014 run inline instead, because they're short).
  - One archive job per event at a time.
  - All data files come from one `REPEATABLE READ, READ ONLY` snapshot. Analytics and the report are computed just before it, and the manifest says so.
- **Streaming end to end:**
  - Each file is an async generator over a server-side cursor (2000 rows per fetch), added lazily to a `yazl` zip (MIT). Files are produced only when the zip reaches them, and hashed (SHA-256) as they're read.
  - The zip output goes into `archive_chunks` (1 MiB `bytea` rows) in the event DB.
  - The API streams the chunks back one by one with `Content-Length` and `X-Checksum-SHA256`.
  - Measured worker peak: about 86 MiB at 50k messages and 94 MiB at 120k (limit 128 MiB), so memory is essentially independent of dataset size.
- **Formats:**
  - JSONL: an envelope plus the **payload exactly as received**.
  - CSV: the same columns as the individual export.
  - ~~**Excel:** a minimal streaming SpreadsheetML writer (`xlsx.ts`)~~ removed by the owner (SPEC §0.13, ADR 0035); CSV opens in spreadsheet tools.
  - **Parquet:** `hyparquet-writer` (MIT), flushed after every row group into the stream, with typed columns including `value_<field>` for numeric schema fields and `payload_json`.
  - GeoJSON for positions and geofences; JSON for alerts, annotations, analytics and configuration; the PDF report; SVG charts.
  - `diagnostics/rejected-payloads.jsonl` is separate from accepted data.
  - A README and `manifest.json`: per-file bytes, rows, SHA-256 and notes; contents counts; completeness cross-checks (rows exported per format against database counts); an exclusions list.
- **Original payload text:** event migration `0006` adds `telemetry_raw.payload_text`, filled at ingestion with `JSON.stringify` of the parsed message. That keeps key order and nesting; `jsonb` alone reorders keys. Rows stored earlier fall back to `jsonb`, and the manifest counts them.
- **Lifecycle and limits:**
  - Downloads are owner-only and available for **24 h**; after that the API returns 410 and housekeeping deletes the chunks.
  - The newest 2 finished archives are kept, and the owner can delete earlier.
  - Size quota: `ARCHIVE_MAX_MB`, default 512. Exceeding it fails the job and frees its chunks.
  - A worker restart fails an interrupted job. Destroying the event removes its DB, and with it every archive.
- **Individual exports:** JSONL (now with original payloads), CSV, and new streamed GeoJSON stay as direct API downloads. Parquet is archive-only (Excel was removed, ADR 0035).

## Consequences
- An archive temporarily stores about its zip size again in the event DB volume (compressed; 8 MiB for 120k messages in the measurement). The quota bounds it.
- Payload preservation is "as parsed and re-serialized". Duplicate keys inside one JSON object and number formatting such as `1.0` versus `1` are normalized by the JSON parser, which is documented. Byte-exact capture would mean splitting the raw request body per message, and isn't done.
- Event-DB migrations reach existing events only when their worker restarts. That's fine before production; a deployment will need to restart workers when it ships event migrations.
