import { gzipSync, gunzipSync } from "node:zlib";

import { del, get, list, put } from "@vercel/blob";
import { z } from "zod";

import { StreamCatalogSchema, type createActivityReader, type StravaActivity } from "./strava";

const PREFIX = "activity-streams/v1/";
const CATALOG = "activity-streams/catalog-v1.json.gz";
// Limit nightly work alongside the activity list, 40 detail requests and 12 zone requests.
const STREAMS_PER_SYNC = 20;
// Only persist the samples needed for training metrics. Discard any unsolicited location data.
const numeric = z.object({ data: z.array(z.number().nullable()) });
const StreamsSchema = z
  .object({
    unavailable: z.literal(true).optional(),
    time: numeric.optional(),
    heartrate: numeric.optional(),
    velocity_smooth: numeric.optional(),
    distance: numeric.optional(),
    altitude: numeric.optional(),
    cadence: numeric.optional(),
    moving: z.object({ data: z.array(z.boolean()) }).optional(),
  })
  .refine((streams) => streams.unavailable || streams.time !== undefined);

type Summary = Pick<
  StravaActivity,
  "id" | "distance" | "moving_time" | "elapsed_time" | "has_heartrate" | "average_heartrate"
>;

export function streamPath(activity: Summary) {
  const { id, distance, moving_time, elapsed_time, has_heartrate, average_heartrate } = activity;
  const hr = has_heartrate === false ? "none" : (average_heartrate ?? "unknown");
  return `${PREFIX}${id}/${distance}-${moving_time}-${elapsed_time ?? "unknown"}-${hr}.json.gz`;
}

export async function listStreamPaths() {
  const paths = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await list({ prefix: PREFIX, cursor });
    for (const blob of page.blobs) paths.add(blob.pathname);
    if (page.hasMore && !page.cursor) throw new Error("Incomplete activity archive listing");
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return paths;
}

async function writeCompressed(path: string, value: unknown) {
  const bytes = gzipSync(JSON.stringify(value));
  await put(path, bytes, {
    access: "private",
    addRandomSuffix: false,
    contentType: "application/gzip",
    allowOverwrite: path === CATALOG,
  });
}

async function readCompressed<T>(path: string, schema: z.ZodType<T>) {
  const result = await get(path, { access: "private", useCache: false });
  if (!result) return null;
  if (result.statusCode !== 200) throw new Error("Unable to load archived activity streams");
  const bytes = await new Response(result.stream).arrayBuffer();
  return schema.parse(JSON.parse(gunzipSync(new Uint8Array(bytes)).toString()));
}

// Stream timestamps are relative. Keep dates and sport types available for offline recalculation.
export function writeStreamCatalog(summaries: StravaActivity[]) {
  return writeCompressed(CATALOG, StreamCatalogSchema.parse(summaries));
}

export function readStreamCatalog() {
  return readCompressed(CATALOG, StreamCatalogSchema);
}

export async function writeActivityStreams(path: string, value: unknown) {
  const streams = StreamsSchema.parse(value);
  await writeCompressed(path, streams);
  return streams;
}

export function readActivityStreams(path: string) {
  return readCompressed(path, StreamsSchema);
}

type StreamReader = Pick<ReturnType<typeof createActivityReader>, "streamsForActivity">;

/** Only call after a complete activity listing. An interrupted batch resumes from the stored paths. */
export async function syncActivityStreams(summaries: Summary[], reader: StreamReader) {
  const existing = await listStreamPaths();
  const paths = new Map<number, string>();
  const pending: Summary[] = [];
  for (const activity of summaries) {
    const path = streamPath(activity);
    if (existing.has(path)) paths.set(activity.id, path);
    else pending.push(activity);
  }

  for (const activity of pending.slice(0, STREAMS_PER_SYNC)) {
    const path = streamPath(activity);
    try {
      const streams = await reader.streamsForActivity(activity.id);
      await writeActivityStreams(path, streams);
      paths.set(activity.id, path);
    } catch {
      console.warn("Activity stream sync paused. Unfinished activities will be retried.");
      break;
    }
  }

  // Remove deleted activities and obsolete versions only after their replacements are safe.
  const currentIds = new Set(summaries.map((a) => a.id));
  const obsolete: string[] = [];
  for (const path of existing) {
    const id = Number(path.slice(PREFIX.length).split("/")[0]);
    if (!Number.isSafeInteger(id) || !path.endsWith(".json.gz")) continue;
    if (!currentIds.has(id) || (paths.has(id) && paths.get(id) !== path)) obsolete.push(path);
  }
  if (obsolete.length) await del(obsolete);
  return paths;
}
