import { z } from "zod";

import { median, type RunBands } from "./run-bands";

const DAY = 86_400_000;
export const WINDOW_WEEKS = 16;
export const STEP_WEEKS = 2;
export const RANGES = [24, 52, 104, "all"] as const;
export type ProgressRange = (typeof RANGES)[number];
export const MIN_RUNS = 3;
const MIN_BAND_RUNS = 5;

const PointSchema = z.object({
  count: z.int().min(MIN_RUNS),
  bands: z.int().min(2),
  value: z.number(),
});

const SeriesSchema = z.object({
  metric: z.enum(["pace", "heartRate"]),
  flatOnly: z.boolean(),
  points: z.array(PointSchema.nullable()).min(1),
});

// Only the fields used by the chart cross the server boundary.
export const RunningProgressSchema = z.object({
  version: z.literal(7),
  through: z.iso.date(),
  series: z.array(SeriesSchema),
});

export type ProgressReport = z.infer<typeof RunningProgressSchema>;
export type ProgressPoint = z.infer<typeof PointSchema>;
export type RunningMetric = z.infer<typeof SeriesSchema>["metric"];

export type MeasuredRun = { date: string; flat: boolean; bands: RunBands | null };

function reference(runs: MeasuredRun[], metric: RunningMetric) {
  // A fixed reference keeps historical readings comparable as new runs arrive.
  const groups = new Map<string, { baseline: number[]; later: number }>();
  for (const { date, bands } of runs) {
    if (!bands) continue;
    for (const [key, value] of Object.entries(bands[metric])) {
      const group = groups.get(key) ?? { baseline: [], later: 0 };
      if (date < "2026-01-01") group.baseline.push(value);
      else group.later++;
      groups.set(key, group);
    }
  }
  const benchmarks = new Map<string, number>();
  for (const [key, { baseline, later }] of groups) {
    if (baseline.length >= MIN_BAND_RUNS && later >= MIN_BAND_RUNS) benchmarks.set(key, median(baseline));
  }
  return benchmarks;
}

function scoreRuns(runs: MeasuredRun[], metric: RunningMetric) {
  const benchmarks = reference(runs, metric);
  return runs.map(({ date, flat, bands }) => {
    const differences: number[] = [];
    const keys: string[] = [];
    for (const [key, value] of Object.entries(bands?.[metric] ?? {})) {
      const typical = benchmarks.get(key);
      if (typical === undefined) continue;
      keys.push(key);
      differences.push(typical - value);
    }
    // A longer run can cover several bands but still gets one vote.
    const value = differences.length ? median(differences) : null;
    return { time: Date.parse(date), flat, keys, value, pending: !bands };
  });
}

function windowPoint(runs: ReturnType<typeof scoreRuns>, end: number): ProgressPoint | null {
  const values: number[] = [];
  const bands = new Set<string>();
  for (const run of runs) {
    if (run.time > end || run.time <= end - WINDOW_WEEKS * 7 * DAY) continue;
    if (run.pending) return null;
    if (run.value === null) continue;
    values.push(run.value);
    for (const key of run.keys) bands.add(key);
  }
  if (values.length < MIN_RUNS || bands.size < 2) return null;
  return { count: values.length, bands: bands.size, value: Number(median(values).toFixed(1)) };
}

function consistentHistory(points: (ProgressPoint | null)[]) {
  // Overlapping windows can repeat isolated early runs. Start at sustained coverage.
  let consecutive = 0;
  for (const [index, point] of points.entries()) {
    consecutive = point && point.count >= 5 ? consecutive + 1 : 0;
    if (consecutive === 3) return points.slice(index - 2);
  }
  return points.slice(points.findIndex(Boolean));
}

export function buildRunningProgress(activities: MeasuredRun[], through: string): ProgressReport {
  const runs = activities.filter(({ date }) => date >= "2024-01-01" && date <= through);
  const end = Date.parse(through);
  const oldest = runs.reduce((time, run) => Math.min(time, Date.parse(run.date)), end);
  const intervals = Math.floor((end - oldest) / (STEP_WEEKS * 7 * DAY));
  const series: ProgressReport["series"] = [];
  for (const metric of ["pace", "heartRate"] as const) {
    const scored = scoreRuns(runs, metric);
    for (const flatOnly of [false, true]) {
      const eligible = flatOnly ? scored.filter((run) => run.flat) : scored;
      const points = Array.from({ length: intervals + 1 }, (_, index) =>
        windowPoint(eligible, end - (intervals - index) * STEP_WEEKS * 7 * DAY),
      );
      if (points.some(Boolean)) series.push({ metric, flatOnly, points: consistentHistory(points) });
    }
  }
  return RunningProgressSchema.parse({ version: 7, through, series });
}

type ComparisonOptions = {
  report: ProgressReport;
  weeks: ProgressRange;
  metric: RunningMetric;
  flatOnly: boolean;
};

export function selectComparison(options: ComparisonOptions) {
  const { report, weeks, metric, flatOnly } = options;
  const series = report.series.find((item) => item.metric === metric && item.flatOnly === flatOnly);
  if (!series) return;

  // Slice end dates only. Even the leftmost point includes the preceding 16 weeks.
  const points = weeks === "all" ? series.points : series.points.slice(-(1 + weeks / STEP_WEEKS));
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

export function runValueLabel(metric: RunningMetric, value: number) {
  if (metric === "pace") {
    if (value === 0) return "s/km";
    return value > 0 ? "s/km faster" : "s/km slower";
  }
  if (value === 0) return "bpm";
  return value > 0 ? "bpm lower" : "bpm higher";
}

export function formatRunValue(metric: RunningMetric, value: number) {
  return `${Math.abs(value)} ${runValueLabel(metric, value)}`;
}
