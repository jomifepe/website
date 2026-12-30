import { get, put } from "@vercel/blob";
import { z } from "zod";

import { computeSportSet, createZoneReader } from "./strava";
import type { StoredActivity } from "./workouts-store";
import { HeartRateRangeSchema, ZoneTotalsSchema } from "./zone-pace";

const ZONE_BLOB_PATH = "workouts-zone2.json";
// Leave room for activity pages and best-effort details in Strava's 15-minute read budget.
const STREAMS_PER_SYNC = 12;

const ZoneEntrySchema = z.object({
  fingerprint: z.string(),
  // A completed run can have no usable Zone 2 intervals. An absent entry still needs fetching.
  totals: ZoneTotalsSchema.nullable(),
});

export const ZoneHistorySchema = z.object({
  version: z.literal(1),
  zone: HeartRateRangeSchema,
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

  // Pin one range for the whole series. Changing HR targets mid-series distorts pace comparisons.
  let zone = previous?.zone;
  if (pending.length) {
    try {
      const reader = await createZoneReader();
      zone ??= await reader.zoneForRun(pending[0].stravaId);
      for (const activity of pending.slice(0, STREAMS_PER_SYNC)) {
        const totals = await reader.totalsForRun(activity.stravaId, zone);
        runs[activity.stravaId] = { fingerprint: fingerprint(activity), totals };
      }
    } catch {
      // Stop on a failed request (including rate limits). Save completed work and retry next sync.
      console.warn("Zone 2 sync paused. Unfinished runs will be retried.");
    }
  }
  if (!zone) return null;
  if (previous && !pending.length && Object.keys(runs).length === Object.keys(previous.runs).length) return previous;

  const history = ZoneHistorySchema.parse({ version: 1, zone, runs });
  await put(ZONE_BLOB_PATH, JSON.stringify(history), {
    access: "private",
    addRandomSuffix: false,
    ifMatch: snapshot?.etag,
  });
  return history;
}
