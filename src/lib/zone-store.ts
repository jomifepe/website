import { get, put } from "@vercel/blob";
import { z } from "zod";

import { computeSportSet, createZoneReader } from "./strava";
import type { StoredActivity } from "./workouts-store";
import { ZoneMeasurementSchema } from "./zone-pace";

const ZONE_BLOB_PATH = "workouts-zone2-v2.json";
// Leave room for activity pages and best-effort details in Strava's 15-minute read budget.
const RUNS_PER_SYNC = 12;

// Every completed run has an entry, even when Strava has no usable Zone 2 samples.
const ZoneEntrySchema = ZoneMeasurementSchema.extend({ fingerprint: z.string() });

export const ZoneHistorySchema = z.object({
  version: z.literal(2),
  runs: z.record(z.string().regex(/^\d+$/), ZoneEntrySchema),
});
export type ZoneHistory = z.infer<typeof ZoneHistorySchema>;

type Activity = Pick<
  StoredActivity,
  "stravaId" | "sport_type" | "listFingerprint" | "distance" | "moving_time" | "has_heartrate" | "average_heartrate"
>;

function fingerprint(activity: Activity) {
  return activity.listFingerprint ?? `${activity.distance}:${activity.moving_time}`;
}

function eligible(activity: Activity) {
  return (
    computeSportSet(activity.sport_type) === "run" &&
    activity.has_heartrate !== false &&
    (activity.has_heartrate || (activity.average_heartrate ?? 0) > 0)
  );
}

export function zoneEntry(activity: Activity, history: ZoneHistory | null) {
  if (!history || !eligible(activity)) return;
  const entry = history.runs[activity.stravaId];
  if (entry?.fingerprint === fingerprint(activity)) return entry;
}

export async function readZoneHistory() {
  const result = await get(ZONE_BLOB_PATH, {
    access: "private",
    useCache: false,
    // Compressed responses carry a weak ETag. Conditional writes need the stored object's ETag.
    headers: { "Accept-Encoding": "identity" },
  });
  if (!result) return null;
  if (result.statusCode !== 200) throw new Error("Could not read the latest Zone 2 history");
  return {
    history: ZoneHistorySchema.parse(await new Response(result.stream).json()),
    etag: result.blob.etag,
  };
}

/** Call only with a complete newest-first activity list. Removed runs are pruned on every sync. */
export async function syncZoneHistory(activities: Activity[]) {
  const snapshot = await readZoneHistory();
  const previous = snapshot?.history ?? null;
  const runs: ZoneHistory["runs"] = {};
  const pending: Activity[] = [];
  for (const activity of activities) {
    if (!eligible(activity)) continue;
    const entry = zoneEntry(activity, previous);
    if (entry) runs[activity.stravaId] = entry;
    else pending.push(activity);
  }

  if (pending.length) {
    try {
      const reader = await createZoneReader();
      for (const activity of pending.slice(0, RUNS_PER_SYNC)) {
        const id = activity.stravaId;
        const zone = await reader.zoneForRun(id);
        const totals = zone?.time ? await reader.totalsForRun(id, zone) : null;
        runs[id] = { fingerprint: fingerprint(activity), zone, totals };
      }
    } catch {
      // Stop on a failed request (including rate limits). Save completed work and retry next sync.
      console.warn("Zone 2 sync paused. Unfinished runs will be retried.");
    }
  }
  if (!previous && !Object.keys(runs).length) return null;
  if (previous && !pending.length && Object.keys(runs).length === Object.keys(previous.runs).length) return previous;

  const history = ZoneHistorySchema.parse({ version: 2, runs });
  await put(ZONE_BLOB_PATH, JSON.stringify(history), {
    access: "private",
    addRandomSuffix: false,
    ifMatch: snapshot?.etag,
  });
  return history;
}
