import { z } from "zod";

import type { SanitizedActivity } from "./strava";
import type { ZoneMeasurement } from "./zone-pace";

const DAY = 86_400_000;
export const WINDOW_WEEKS = 12;
export const STEP_WEEKS = 4;
export const RANGES = [24, 52, 104, "all"] as const;
export type ProgressRange = (typeof RANGES)[number];
export const MIN_RUNS = 3;
export const MIN_RUN_MINUTES = 20;
export const MIN_ZONE_MINUTES = 20;

function pointCount(weeks: number) {
  return 1 + Math.ceil((weeks - WINDOW_WEEKS) / STEP_WEEKS);
}

const PointSchema = z.object({
  count: z.int().min(MIN_RUNS),
  pace: z.number().positive(),
  heartRate: z.number().positive(),
  efficiency: z.number().positive(),
  zoneSeconds: z
    .number()
    .min(MIN_ZONE_MINUTES * 60)
    .optional(),
});

const SeriesSchema = z.object({
  metric: z.enum(["pace", "efficiency"]),
  flatOnly: z.boolean(),
  points: z.array(PointSchema.nullable()).min(pointCount(104)),
});

// Only the fields used by the chart cross the server boundary.
export const RunningProgressSchema = z
  .object({
    version: z.literal(6),
    through: z.iso.date(),
    series: z.array(SeriesSchema),
  })
  .refine(({ series }) =>
    series.every(
      ({ metric, points }) => metric !== "pace" || points.every((point) => !point || point.zoneSeconds !== undefined),
    ),
  );

export type ProgressReport = z.infer<typeof RunningProgressSchema>;
export type ProgressPoint = z.infer<typeof PointSchema>;
export type RunningMetric = z.infer<typeof SeriesSchema>["metric"];

type Activity = Pick<
  SanitizedActivity,
  | "sport_type"
  | "startDate"
  | "distance"
  | "moving_time"
  | "total_elevation_gain"
  | "has_heartrate"
  | "average_heartrate"
> & { zoneMeasurement?: ZoneMeasurement };

function getRuns(activities: Activity[], through: string) {
  const end = Date.parse(through);
  const runs = [];
  for (const activity of activities) {
    if (activity.sport_type !== "Run" || activity.distance <= 0 || activity.moving_time <= 0) continue;
    const heartRate = activity.average_heartrate ?? 0;
    if (activity.has_heartrate === false || (!activity.has_heartrate && heartRate <= 0)) continue;
    // startDate is a calendar date in the athlete's timezone. Count whole days without DST shifts.
    const age = (end - Date.parse(activity.startDate)) / DAY;
    if (!Number.isInteger(age) || age < 0) continue;
    const km = activity.distance / 1000;
    runs.push({
      age,
      flat: activity.total_elevation_gain / km <= 10,
      seconds: activity.moving_time,
      pace: activity.moving_time / km,
      heartRate,
      zoneMeasurement: activity.zoneMeasurement,
    });
  }
  return runs;
}

type Run = ReturnType<typeof getRuns>[number];

function median(values: number[]) {
  values.sort((a, b) => a - b);
  return (values[Math.floor(values.length / 2)] + values[Math.floor((values.length - 1) / 2)]) / 2;
}

function efficiencyPoint(window: Run[]): ProgressPoint | null {
  const runs = window.filter((run) => run.seconds >= MIN_RUN_MINUTES * 60 && run.heartRate > 0);
  if (runs.length < MIN_RUNS) return null;
  const efficiency = median(runs.map((run) => 60_000 / (run.pace * run.heartRate)));
  return {
    count: runs.length,
    pace: Math.round(median(runs.map((run) => run.pace))),
    heartRate: Math.round(median(runs.map((run) => run.heartRate))),
    efficiency: Number(efficiency.toFixed(2)),
  };
}

function zonePacePoint(window: Run[]): ProgressPoint | null {
  let count = 0;
  let seconds = 0;
  let meters = 0;
  let beats = 0;
  let zoneSeconds = 0;
  for (const { zoneMeasurement } of window) {
    // Don't chart a partially backfilled period. A completed run with no time in zone is fine.
    if (!zoneMeasurement) return null;
    const { zone, totals } = zoneMeasurement;
    if (!zone?.time || !totals) continue;
    // Show Strava's own time in zone. Pace and HR use only intervals with paired samples.
    zoneSeconds += zone.time;
    count++;
    seconds += totals.seconds;
    meters += totals.meters;
    beats += totals.beats;
  }
  if (count < MIN_RUNS || Math.min(seconds, zoneSeconds) < MIN_ZONE_MINUTES * 60) return null;

  // Pool the intervals so a few seconds in zone don't count as much as an entire easy run.
  return {
    count,
    pace: Math.round((seconds * 1000) / meters),
    heartRate: Math.round((beats * 60) / seconds),
    efficiency: Number((meters / beats).toFixed(2)),
    zoneSeconds,
  };
}

export function buildRunningProgress(activities: Activity[], through: string): ProgressReport {
  const runs = getRuns(activities, through);
  const series: ProgressReport["series"] = [];
  const oldest = runs.reduce((age, run) => Math.max(age, run.age), 0);
  const length = pointCount(Math.max(104, (oldest + 1) / 7));

  for (const flatOnly of [false, true]) {
    const eligible = flatOnly ? runs.filter((run) => run.flat) : runs;
    const windows = Array.from({ length }, (_, i) => {
      const offset = (length - 1 - i) * STEP_WEEKS * 7;
      return eligible.filter((run) => run.age >= offset && run.age < offset + WINDOW_WEEKS * 7);
    });

    const pace = windows.map(zonePacePoint);
    if (pace.some(Boolean)) series.push({ metric: "pace", flatOnly, points: pace });
    const points = windows.map(efficiencyPoint);
    if (points.some(Boolean)) series.push({ metric: "efficiency", flatOnly, points });
  }
  return RunningProgressSchema.parse({ version: 6, through, series });
}

type ComparisonOptions = {
  report: ProgressReport;
  weeks: ProgressRange;
  metric: RunningMetric;
  flatOnly: boolean;
};

function consistentHistory(points: (ProgressPoint | null)[]) {
  // A few early runs can appear in several overlapping windows as the report date moves.
  // Require three consecutive windows with an average of at least one run every two weeks.
  const minimumRuns = WINDOW_WEEKS / 2;
  const requiredWindows = 3;
  let consecutive = 0;
  for (const [index, point] of points.entries()) {
    consecutive = point && point.count >= minimumRuns ? consecutive + 1 : 0;
    if (consecutive === requiredWindows) return points.slice(index + 1 - requiredWindows);
  }
  // Keep short histories visible until there's enough data to establish a baseline.
  return points;
}

export function selectComparison(options: ComparisonOptions) {
  const { report, weeks, metric, flatOnly } = options;
  const series = report.series.find((item) => item.metric === metric && item.flatOnly === flatOnly);
  if (!series) return;

  const points = weeks === "all" ? consistentHistory(series.points) : series.points.slice(-pointCount(weeks));
  if (!points.some(Boolean)) return;
  return { points, earlier: points[0], recent: points.at(-1) };
}

export function formatRunDate(through: string, weeksAgo: number, short = false) {
  const time = Date.parse(through) - weeksAgo * 7 * DAY;
  return new Date(time).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: short ? undefined : "numeric",
    timeZone: "UTC",
  });
}

export function formatRunValue(metric: RunningMetric, value: number) {
  if (metric === "efficiency") return value.toFixed(2);
  const seconds = Math.round(value);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
