# ADR 0022: Device groups as overlapping, coloured sets used across views

Status: accepted (2026-12-01)

## Context
The spec mentions groups throughout: registration (§10), the map and dashboard (group filtering, membership), alert rules targeting "individual devices, groups, or all devices" (§13), playback "device and group filtering" (§15), analytics "device and group comparisons" (§16), and reports and archives ("device-groups.json", group summaries, §17). Until now every view worked per device only.

## Decision
- **Model (event DB, migration `0008`):** `device_groups` (unique name, colour, description) and `device_group_members` (many-to-many, so a device can be in several groups, for example a team and a shift). Cascade deletes keep membership consistent. At most 50 groups per event.
- **Alert rules:** `target_device_id` or `target_group_id` (at most one; neither means all devices). The worker checks the target before evaluating a rule. Deleting a group **deletes the rules that target it** rather than silently widening them to all devices.
- **API:** `/api/events/:id/groups` (list with members, create with a palette colour by default, rename or recolour, delete, replace members). The CSV device upload takes a `group` column (`;`-separated; groups are created on demand). Devices and map state carry group membership, and the map state lists groups with colours.
- **Everywhere else:**
  - **Map:** group filter chips, and markers in the group's colour.
  - **Playback:** group chips select the member devices.
  - **Alert rules:** target selector (all, a group, a device).
  - **Analytics:** a `groups` section with members, messages, mean availability, total distance, outliers and field means weighted by sample count, plus a comparison table.
  - **PDF report:** a group summary table.
  - **Archive:** real `device-groups.json`, and `devices.csv` gains a `groups` column.
- **Permissions:** observers can see groups; administrators and owners can change them (ADR 0017).

## Consequences
- A device in several groups counts in each group's aggregates; the methods text says so.
- Group colours come from the validated categorical palette by default. Owners can choose any colour, which isn't checked for colour-vision accessibility.
