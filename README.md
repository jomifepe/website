website

```bash
bun install
bun run dev
```

## Recalculate workout charts

Run `bun run workouts:replay` with the private Blob credentials configured. Pass a date such as `bun run workouts:replay 2026-12-30` to reproduce a report through a specific day. The command prints only the aggregate chart JSON. It reads the saved activity catalog, run streams and heart rate zones without contacting Strava or publishing changes.

The scheduled sync saves compressed samples for each activity and updates the chart report. Page loads read the prepared report and recent workout summary. A missing report stays hidden until the next sync.
