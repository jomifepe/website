import { readActivityStreams, readStreamCatalog, streamPath } from "~/lib/activity-streams";
import { buildRunningProgress } from "~/lib/running-progress";
import { measureZonePace } from "~/lib/zone-pace";
import { readZoneHistory } from "~/lib/zone-store";

// Recalculate the chart from private Blob storage without calling Strava or changing the live report.
const through = process.argv[2] ?? new Date().toISOString().slice(0, 10);
const [catalog, snapshot] = await Promise.all([readStreamCatalog(), readZoneHistory()]);
if (!catalog || !snapshot) throw new Error("Missing activity catalog or heart rate zones");

const runs = catalog.filter((a) => a.sport_type === "Run" && (a.has_heartrate ?? (a.average_heartrate ?? 0) > 0));
const measured = [];
for (let start = 0; start < runs.length; start += 8) {
  const batch = await Promise.all(
    runs.slice(start, start + 8).map(async (activity) => {
      const path = streamPath(activity);
      const entry = snapshot.history.runs[activity.id];
      if (
        !entry ||
        entry.fingerprint !== `${activity.distance}:${activity.moving_time}` ||
        (entry.streamPath && entry.streamPath !== path)
      ) {
        throw new Error("Zone history is incomplete or out of date");
      }
      const streams = await readActivityStreams(path);
      if (!streams) throw new Error("Missing archived run");
      const { zone } = entry;
      const totals = zone?.time ? measureZonePace(streams, zone) : null;
      return { ...activity, startDate: activity.start_date_local.slice(0, 10), zoneMeasurement: { zone, totals } };
    }),
  );
  measured.push(...batch);
}

process.stdout.write(JSON.stringify(buildRunningProgress(measured, through)) + "\n");
