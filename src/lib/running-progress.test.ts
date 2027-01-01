import { describe, expect, it } from "vitest";

import {
  buildRunningProgress,
  formatRunDate,
  formatRunValue,
  selectComparison,
  RunningProgressSchema,
  STEP_WEEKS,
  type ProgressRange,
  type ProgressReport,
  type RunningMetric,
} from "./running-progress";

const through = "2026-12-29";
const day = 86_400_000;

function run(age: number, pace = 300, heartRate = 150) {
  return {
    sport_type: "Run" as const,
    startDate: new Date(Date.parse(through) - age * day).toISOString().slice(0, 10),
    moving_time: 5 * pace,
    distance: 5000,
    total_elevation_gain: 50,
    average_heartrate: heartRate,
  };
}

function comparison(report: ProgressReport, metric: RunningMetric, weeks: ProgressRange = 24, flatOnly = false) {
  return selectComparison({ report, metric, weeks, flatOnly });
}

function samplePoint(count: number, pace = 400) {
  return { count, pace, heartRate: 145, efficiency: 1.03, zoneSeconds: 1800 };
}

describe("All history", () => {
  it("uses the first sustained stretch for the chart, dates and comparison in both terrain modes", () => {
    const baseline = samplePoint(7, 433);
    const recent = samplePoint(40, 376);
    const kept = [
      baseline,
      samplePoint(11),
      samplePoint(21),
      null,
      ...Array.from({ length: 23 }, () => samplePoint(15)),
      recent,
    ];
    const points = [samplePoint(5, 378), samplePoint(4, 381), null, ...kept];
    for (const metric of ["pace", "efficiency"] as const) {
      for (const flatOnly of [false, true]) {
        const report = RunningProgressSchema.parse({
          version: 6,
          through: "2026-12-30",
          series: [{ metric, flatOnly, points }],
        });
        const selected = comparison(report, metric, "all", flatOnly);
        expect(selected).toEqual({ points: kept, earlier: baseline, recent });
        expect(formatRunDate(report.through, (kept.length - 1) * STEP_WEEKS)).toBe("Dec 4, 2024");
        expect(report.series[0].points).toEqual(points);
      }
    }
  });

  it("skips a brief cluster even if the rolling dates leave no gap, and preserves fixed ranges", () => {
    const start = [
      samplePoint(4),
      samplePoint(4),
      samplePoint(3),
      samplePoint(3),
      samplePoint(7),
      samplePoint(8),
      samplePoint(5),
    ];
    const kept = Array.from({ length: 17 }, () => samplePoint(6));
    const points = [...start, ...kept];
    const report: ProgressReport = { version: 6, through, series: [{ metric: "pace", flatOnly: false, points }] };
    expect(comparison(report, "pace", "all")?.points).toEqual(kept);
    expect(comparison(report, "pace", 104)?.points).toEqual(points);
    expect(comparison(report, "pace", 52)?.points).toEqual(points.slice(-11));
    expect(comparison(report, "pace", 24)?.points).toEqual(points.slice(-4));
  });
});

describe("buildRunningProgress", () => {
  it("takes the median of individual meters per beat, independent of the median speed and HR", () => {
    const report = buildRunningProgress([run(4, 250, 200), run(3, 300, 120), run(2, 400, 150)], through);
    expect(comparison(report, "efficiency")?.recent).toEqual({ count: 3, pace: 300, heartRate: 150, efficiency: 1.2 });
  });

  it("ignores incomplete records, short runs and different sports and applies the optional climb limit per km", () => {
    const report = buildRunningProgress(
      [
        run(1),
        run(2),
        run(3),
        { ...run(4), total_elevation_gain: 51 },
        { ...run(5), sport_type: "TrailRun" },
        { ...run(6), sport_type: "VirtualRun" },
        { ...run(7), sport_type: "Ride" },
        { ...run(8), average_heartrate: undefined },
        { ...run(9), has_heartrate: false },
        { ...run(10), distance: 0 },
        { ...run(11), moving_time: 1199 },
        { ...run(12), startDate: "bad date" },
        run(13, 300, 0),
        run(-1),
      ],
      through,
    );
    expect(comparison(report, "efficiency")?.recent?.count).toBe(4);
    expect(comparison(report, "efficiency", 24, true)?.recent?.count).toBe(3);
  });

  it("preserves empty 12-week windows and separates adjacent first and last periods exactly", () => {
    const report = buildRunningProgress(
      [run(168), run(167), run(166), run(165), run(84), run(83), run(1), run(0)],
      through,
    );
    expect(comparison(report, "efficiency")?.points).toMatchObject([{ count: 4 }, null, null, { count: 3 }]);
    expect(comparison(report, "efficiency", 52)?.points).toHaveLength(11);
    expect(comparison(report, "efficiency", 104)?.points).toHaveLength(24);
  });

  it("suppresses under-sampled windows and excludes identifying fields from the report", () => {
    const activities = [run(1), run(2), run(3)].map((item) => ({
      ...item,
      slug: "secret",
      stravaId: 123,
      routeSvgPaths: { card: "secret" },
    }));
    expect(buildRunningProgress(activities.slice(1), through).series).toEqual([]);
    const report = buildRunningProgress(activities, through);
    expect(Object.keys(report)).toEqual(["version", "through", "series"]);
    expect(Object.keys(report.series[0])).toEqual(["metric", "flatOnly", "points"]);
    expect(comparison(report, "efficiency")?.recent).toEqual({ count: 3, pace: 300, heartRate: 150, efficiency: 1.33 });
  });
});

const zone = { min: 124, max: 153 };

function measuredRun(age: number, seconds = 600, meters = 1500, hr = 140) {
  return {
    ...run(age),
    zoneMeasurement: { zone: { ...zone, time: seconds }, totals: { seconds, meters, beats: (seconds * hr) / 60 } },
  };
}

describe("Zone 2 pace", () => {
  it("uses pooled time per kilometer and time-weighted heart rate, including sections of harder runs", () => {
    const report = buildRunningProgress(
      [
        { ...measuredRun(1, 1200, 4000, 150), average_heartrate: 170 },
        measuredRun(2, 300, 500, 140),
        measuredRun(3, 300, 500, 130),
        { ...run(4), zoneMeasurement: { zone: null, totals: null } },
        { ...run(5), has_heartrate: false },
      ],
      through,
    );
    expect(report).not.toHaveProperty("zone");
    expect(comparison(report, "pace")?.recent).toEqual({
      count: 3,
      pace: 360,
      heartRate: 145,
      zoneSeconds: 1800,
      efficiency: 1.15,
    });
    expect(comparison(report, "efficiency")?.recent?.pace).toBe(300);
  });

  it("never substitutes whole-run pace when a measurement is pending or the recorded range is missing", () => {
    const measured = [measuredRun(1), measuredRun(2), measuredRun(3)];
    expect(comparison(buildRunningProgress([run(1), run(2), run(3)], through), "pace")).toBeUndefined();
    const report = buildRunningProgress(
      [...measured, run(4), measuredRun(108), measuredRun(109), measuredRun(110)],
      through,
    );
    expect(comparison(report, "pace")?.recent).toBeNull();
    expect(comparison(report, "pace")?.earlier?.pace).toBe(400);
    expect(comparison(report, "efficiency")?.recent?.pace).toBe(300);
  });

  it("shows reported zone time separately from the paired samples used to estimate pace", () => {
    const runs = [measuredRun(1), measuredRun(2), measuredRun(3)];
    runs[0].zoneMeasurement.zone = { min: 126, max: 156, time: 650 };
    const report = buildRunningProgress(runs, through);
    expect(comparison(report, "pace")?.recent).toMatchObject({ pace: 400, zoneSeconds: 1850 });
    expect(JSON.stringify(report)).not.toMatch(/zoneMeasurement|fingerprint|"min"|"max"/);
  });

  it("requires three contributing runs and at least twenty minutes in the zone per window", () => {
    const runs = [measuredRun(1, 600), measuredRun(2, 600)];
    expect(comparison(buildRunningProgress(runs, through), "pace")).toBeUndefined();
    const short = [measuredRun(1, 399), measuredRun(2, 400), measuredRun(3, 400)];
    expect(comparison(buildRunningProgress(short, through), "pace")).toBeUndefined();
    const exact = [measuredRun(1, 400), measuredRun(2, 400), measuredRun(3, 400)];
    expect(comparison(buildRunningProgress(exact, through), "pace")?.recent?.count).toBe(3);
  });

  it("keeps all measured history available and applies the terrain filter to both metrics", () => {
    const report = buildRunningProgress(
      [
        measuredRun(924),
        measuredRun(921),
        measuredRun(914),
        measuredRun(3),
        measuredRun(2),
        { ...measuredRun(1), total_elevation_gain: 51 },
      ],
      through,
    );
    for (const metric of ["pace", "efficiency"] as const) {
      expect(comparison(report, metric, "all")?.earlier?.count).toBe(3);
      expect(comparison(report, metric, "all")?.recent?.count).toBe(3);
      expect(comparison(report, metric, "all", true)?.recent).toBeNull();
      expect(comparison(report, metric, 104)?.earlier).toBeNull();
      expect(comparison(report, metric, "all")?.points.length).toBeGreaterThan(24);
    }
  });

  it("keeps identities, samples and private totals out of the public chart even if extra fields enter the cached report", () => {
    const report = buildRunningProgress([measuredRun(1), measuredRun(2), measuredRun(3)], through);
    const data = structuredClone(report);
    const point = data.series[0].points.at(-1);
    expect(point).toBeTruthy();
    if (point)
      Object.assign(point, {
        stravaId: 123,
        stream: [1, 2],
        runs: ["secret"],
        listFingerprint: "secret",
        slug: "secret",
      });
    expect(RunningProgressSchema.parse({ ...data, activities: ["secret"] })).toEqual(report);
    expect(JSON.stringify(report)).not.toMatch(
      /zoneMeasurement|meters|beats|stravaId|fingerprint|routeSvgPaths|heartrate/,
    );
  });
});

it("formats calendar dates in UTC and carries rounded seconds into the next minute", () => {
  expect(formatRunDate("2026-03-01", 4)).toBe("Feb 1, 2026");
  expect(formatRunValue("pace", 299.8)).toBe("5:00");
  expect(formatRunValue("efficiency", 1.2)).toBe("1.20");
});
