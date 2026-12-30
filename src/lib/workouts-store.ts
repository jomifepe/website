import { get, put } from "@vercel/blob";
import { z } from "zod";

import { extractRunBestEfforts, reduceAllTimeBestEfforts, type BestEfforts } from "./best-efforts";
import { buildRunningProgress, RunningProgressSchema } from "./running-progress";
import {
  computeSportSet,
  fetchActivities,
  fetchActivityDetail,
  fetchAllPublicActivities,
  sanitizeActivity,
  sanitizeActivityDetail,
  SportTypeSchema,
  type SanitizedActivity,
  type SanitizedActivityDetail,
  type StravaActivity,
} from "./strava";
import { readZoneHistory, syncZoneHistory, zoneEntry, type ZoneHistory } from "./zone-store";

const WORKOUTS_BLOB_PATH = "workouts.json";
// Keep progress out of the recent activity payload shared with the home page.
const PROGRESS_BLOB_PATH = "workouts-progress.json";
const SITE_BLOB_PATH = "workouts-site.json";
// current week + last week + slack for the doc being up to a day old
const SITE_WINDOW_DAYS = 15;
const SITE_MIN_ACTIVITIES = 2;
const DETAIL_BUDGET_PER_RUN = 40;
const RECENT_ACTIVITIES_PAGE_SIZE = 28;

const SanitizedActivitySchema = z.object({
  slug: z.string(),
  startDate: z.string(),
  sport_type: SportTypeSchema,
  timeOfDay: z.enum(["morning", "afternoon", "evening"]),
  dateDisplay: z.string(),
  dateDisplayShort: z.string(),
  title: z.string(),
  moving_time: z.number(),
  elapsed_time: z.number().optional(),
  distance: z.number(),
  total_elevation_gain: z.number(),
  routeSvgPaths: z
    .object({
      card: z.string(),
      dialog: z.string(),
    })
    .nullable(),
  has_heartrate: z.boolean().optional(),
  average_heartrate: z.number().optional(),
  max_heartrate: z.number().optional(),
  average_speed: z.number().optional(),
  average_cadence: z.number().optional(),
  pr_count: z.number().optional(),
  suffer_score: z.number().optional(),
  kilojoules: z.number().optional(),
  average_watts: z.number().optional(),
  max_watts: z.number().optional(),
  weighted_average_watts: z.number().optional(),
  device_watts: z.boolean().optional(),
});

const StoredActivitySchema = SanitizedActivitySchema.extend({
  stravaId: z.number(),
  calories: z.number().optional(),
  runBestEfforts: z.record(z.string(), z.number()).optional(),
  /** From the activity list API — detail responses can disagree on moving_time. */
  listFingerprint: z.string().optional(),
});

const WorkoutsDocumentSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string(),
  backfillComplete: z.boolean(),
  activities: z.array(StoredActivitySchema),
});

const SiteDocumentSchema = z.object({
  version: z.literal(1),
  updatedAt: z.string(),
  activities: z.array(StoredActivitySchema),
  bestEfforts: z.record(z.string(), z.number()).nullable(),
});

export type StoredActivity = z.infer<typeof StoredActivitySchema>;
type WorkoutsDocument = z.infer<typeof WorkoutsDocumentSchema>;
type SiteDocument = z.infer<typeof SiteDocumentSchema>;

export type WorkoutsLoaderData = {
  activities: SanitizedActivity[];
  bestEfforts: BestEfforts | null;
};

function blobConfigured() {
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN);
}

function emptyDocument(): WorkoutsDocument {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    backfillComplete: false,
    activities: [],
  };
}

async function readPrivateJson<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  if (!blobConfigured()) return null;

  const result = await get(path, { access: "private" });
  if (!result || result.statusCode !== 200 || !result.stream) return null;

  const text = await new Response(result.stream).text();
  return schema.parse(JSON.parse(text));
}

export async function readWorkoutsDocument(): Promise<WorkoutsDocument | null> {
  return readPrivateJson(WORKOUTS_BLOB_PATH, WorkoutsDocumentSchema);
}

async function readSiteDocument(): Promise<SiteDocument | null> {
  return readPrivateJson(SITE_BLOB_PATH, SiteDocumentSchema);
}

function progressFromDocument(doc: WorkoutsDocument, history: ZoneHistory | null) {
  const runs = doc.activities.map((activity) => ({
    ...activity,
    zoneTotals: zoneEntry(activity, history)?.totals,
  }));
  return buildRunningProgress(runs, doc.updatedAt.slice(0, 10), history?.zone);
}

export async function loadRunningProgress() {
  // Rebuild older reports from history until the next sync writes the current format.
  const report = await readPrivateJson(PROGRESS_BLOB_PATH, RunningProgressSchema.nullable().catch(null));
  if (report) return report;

  // The first deploy can use the existing history before the next nightly sync, without a Strava request.
  const doc = await readWorkoutsDocument();
  if (!doc) return null;
  const snapshot = await readZoneHistory();
  return progressFromDocument(doc, snapshot?.history ?? null);
}

/** Expects activities sorted newest first. */
export function selectSiteActivities<T extends { startDate: string }>(activities: T[], now: Date = new Date()): T[] {
  const cutoff = new Date(now.getTime() - SITE_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  return activities.filter((activity, index) => index < SITE_MIN_ACTIVITIES || activity.startDate >= cutoff);
}

function buildSiteDocument(doc: WorkoutsDocument): SiteDocument {
  return {
    version: 1,
    updatedAt: doc.updatedAt,
    activities: selectSiteActivities(doc.activities),
    bestEfforts: doc.backfillComplete ? reduceAllTimeBestEfforts(doc.activities) : null,
  };
}

async function putPrivateJson(path: string, value: unknown) {
  await put(path, JSON.stringify(value), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
  });
}

async function writeSiteDocument(doc: WorkoutsDocument) {
  const site = buildSiteDocument(doc);
  // Discovering older pages can exceed the detail budget. Keep known records visible while
  // filling the gaps, but never carry over an effort from a removed activity.
  if (!doc.backfillComplete && (await readSiteDocument())?.bestEfforts) {
    site.bestEfforts = reduceAllTimeBestEfforts(doc.activities);
  }
  await putPrivateJson(SITE_BLOB_PATH, site);
  return site;
}

async function writeWorkoutsDocument(doc: WorkoutsDocument) {
  if (!blobConfigured()) {
    throw new Error("BLOB_READ_WRITE_TOKEN is not configured");
  }

  await putPrivateJson(WORKOUTS_BLOB_PATH, doc);
  return writeSiteDocument(doc);
}

function listFingerprint(summary: StravaActivity) {
  return `${summary.distance}:${summary.moving_time}`;
}

function storedFromListActivity(activity: StravaActivity, existing?: StoredActivity): StoredActivity {
  const sanitized = sanitizeActivity(activity);
  return {
    ...sanitized,
    stravaId: activity.id,
    calories: existing?.calories,
    runBestEfforts: existing?.runBestEfforts,
    listFingerprint: listFingerprint(activity),
  };
}

function isRunActivity(activity: StoredActivity | StravaActivity) {
  return computeSportSet(activity.sport_type) === "run";
}

function needsDetailFetch(stored: StoredActivity, summary: StravaActivity, previous?: StoredActivity) {
  if (!isRunActivity(stored)) return false;
  if (stored.runBestEfforts === undefined) return true;
  if (!previous?.listFingerprint) return false;
  return previous.listFingerprint !== listFingerprint(summary);
}

function computeBackfillComplete(activities: StoredActivity[]) {
  return activities.every((activity) => !isRunActivity(activity) || activity.runBestEfforts !== undefined);
}

async function applyDetailBudget(activities: StoredActivity[], ids: number[]) {
  const uniqueIds = [...new Set(ids)].slice(0, DETAIL_BUDGET_PER_RUN);

  for (const id of uniqueIds) {
    const index = activities.findIndex((activity) => activity.stravaId === id);
    if (index === -1) continue;

    const stored = activities[index];
    const detail = await fetchActivityDetail(id);
    const sanitizedDetail = sanitizeActivityDetail(detail);
    const runBestEfforts = isRunActivity(stored) ? extractRunBestEfforts(detail.best_efforts) : undefined;

    activities[index] = {
      ...sanitizedDetail,
      stravaId: id,
      calories: detail.calories,
      runBestEfforts,
      listFingerprint: stored.listFingerprint,
    };
  }
}

export async function syncWorkoutsStore() {
  const summaries = await fetchAllPublicActivities();
  const existingDoc = (await readWorkoutsDocument()) ?? emptyDocument();
  const existingById = new Map(existingDoc.activities.map((activity) => [activity.stravaId, activity]));

  const detailQueue: number[] = [];
  const merged: StoredActivity[] = [];

  for (const summary of summaries) {
    const previous = existingById.get(summary.id);
    const stored = storedFromListActivity(summary, previous);
    merged.push(stored);

    if (needsDetailFetch(stored, summary, previous)) {
      detailQueue.push(summary.id);
    }
  }

  merged.sort((a, b) => b.startDate.localeCompare(a.startDate) || b.slug.localeCompare(a.slug));

  await applyDetailBudget(merged, detailQueue);

  const doc: WorkoutsDocument = {
    version: 1,
    updatedAt: new Date().toISOString(),
    backfillComplete: computeBackfillComplete(merged),
    activities: merged,
  };

  await writeWorkoutsDocument(doc);
  // Only a full sync may prune historical runs. The one-page seed is intentionally excluded.
  const history = await syncZoneHistory(doc.activities);
  await putPrivateJson(PROGRESS_BLOB_PATH, progressFromDocument(doc, history));
  return doc;
}

/** First visit before nightly sync: one Strava page so the site is not empty. */
export async function seedWorkoutsStoreFromOnePage() {
  const summaries = await fetchActivities(1, RECENT_ACTIVITIES_PAGE_SIZE);
  const activities = summaries.map((summary) => storedFromListActivity(summary));

  const doc: WorkoutsDocument = {
    version: 1,
    updatedAt: new Date().toISOString(),
    backfillComplete: false,
    activities,
  };

  return writeWorkoutsDocument(doc);
}

function toClientActivity(stored: StoredActivity): SanitizedActivity {
  // Allow-list the recent workout fields. New storage-only fields must never leak to clients.
  return SanitizedActivitySchema.parse(stored);
}

/** Site blob missing (first deploy, before the nightly sync): derive it once from the full blob, or seed. */
async function ensureSiteDocument(): Promise<SiteDocument> {
  const site = await readSiteDocument();
  if (site) return site;

  const doc = await readWorkoutsDocument();
  if (!doc || doc.activities.length === 0) {
    return seedWorkoutsStoreFromOnePage();
  }
  return writeSiteDocument(doc);
}

export async function loadWorkoutsForSite(): Promise<WorkoutsLoaderData> {
  if (!blobConfigured()) {
    return loadWorkoutsLiveFallback();
  }

  const site = await ensureSiteDocument();
  return { activities: site.activities.map(toClientActivity), bestEfforts: site.bestEfforts };
}

async function loadWorkoutsLiveFallback(): Promise<WorkoutsLoaderData> {
  const raw = await fetchActivities(1, RECENT_ACTIVITIES_PAGE_SIZE);
  return {
    activities: raw.map(sanitizeActivity),
    bestEfforts: null,
  };
}

export function storedToActivityDetail(stored: StoredActivity): SanitizedActivityDetail {
  return {
    ...toClientActivity(stored),
    calories: stored.calories ?? null,
  };
}

export async function loadActivityDetailBySlug(slug: string): Promise<SanitizedActivityDetail> {
  if (blobConfigured()) {
    const site = await ensureSiteDocument();
    // older activities are not in the site blob; the route redirects to /workout
    const stored = site.activities.find((activity) => activity.slug === slug);
    if (!stored) throw new Error(`Activity not found: ${slug}`);
    if (stored.calories !== undefined) {
      return storedToActivityDetail(stored);
    }
    const detail = await fetchActivityDetail(stored.stravaId);
    return sanitizeActivityDetail(detail);
  }

  const raw = await fetchActivities(1, RECENT_ACTIVITIES_PAGE_SIZE);
  const match = raw.find((activity) => sanitizeActivity(activity).slug === slug);
  if (!match) throw new Error(`Activity not found: ${slug}`);

  const detail = await fetchActivityDetail(match.id);
  return sanitizeActivityDetail(detail);
}
