# S5 handoff: historical playback

Date: 2026-12-01 · Scope: the S5 acceptance criteria in ROADMAP.md · Verified locally and in CI.

## What works

- **Playback tab on the event page:**
  - A timeline scrubber (1 s steps, keyboard-accessible), Play/Pause, and speeds of 1×, 10×, 60×, 300× and 1800×.
  - From/To date-time range (defaults to the first through the last measurement) and an "Include preflight test data" toggle.
- **Map:** recorded positions and trails in **amber** under a banner saying they aren't current positions. The live Map tab is unchanged.
- **Honest positions:** each device is marked measured, interpolated (only across short gaps), last known, or no recent data (faded). There's no extrapolation, and a device with no data yet at t isn't drawn.
- **"Devices at this time" table:** each device's last measurement before t, its age and up to five numeric fields, exact from the original payloads. Warning values are highlighted, and the checkboxes filter devices on the map and in queries.
- **Alerts and annotations:**
  - Geofence and threshold alerts up to t are listed, and appear as red ticks on the scrubber.
  - Annotations can be added at the current time, optionally tied to the selected device. They show as violet ticks, jump to their time on click, and can be deleted.
- **Sampling:** long tracks are evenly sampled for drawing (first and last points always kept), and the UI says so.
- **API:** owner-only, read-only, 5 s statement timeout. Endpoints are listed in [ADR 0012](adr/0012-historical-playback.md).

## Tests

- `tests/integration/history.test.ts`: 7 tests covering summary, ordering with late arrivals, sampling, windows, state at t, test-data toggle, alerts, annotations, validation, owner-only access, and the migration backfill.
- `tests/unit/playback.test.ts`: 4 tests for the position rules.
- The Playwright map test continues into Playback: banner, scrubber end and start, values at both ends, adding an annotation.
- Full suite: 96/96; Playwright: 3/3.

## Limitations

- No device groups yet, so filtering is per device.
- Sampling is by point index, not time-weighted.
- Times display in the viewer's time zone, not the event's configured one.
- Annotations can't be edited, only added and deleted. Any owner session can delete any annotation (there's one owner per event today).
- Not load-tested on very large datasets. Queries are bounded by the 5 s timeout and the 60,000-point cap.
