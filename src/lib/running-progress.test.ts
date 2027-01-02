import { describe, expect, it } from "vitest";

import {
  buildRunningProgress,
  formatRunDate,
  formatRunValue,
  RunningProgressSchema,
  selectComparison,
  type MeasuredRun,
  type ProgressRange,
} from "./running-progress";

const through = "2026-12-30";
function run(age: number, gain = 0): MeasuredRun {
  const date = new Date(Date.parse(through) - age * 86_400_000).toISOString().slice(0, 10);
  return {
    date,
    flat: true,
    bands: {
      pace: { 150: 390 - gain, 155: 375 - gain },
      heartRate: { 375: 155 - gain / 2, 390: 150 - gain / 2 },
    },
  };
}

const baseline = [780, 777, 774, 771, 768].map((age) => run(age));
const later = [200, 190, 180, 170, 160].map((age) => run(age, 8));
const history = [...baseline, ...later];
const recent = [run(1, 10), run(2, 20), run(3, 30)];

function comparison(runs: MeasuredRun[], weeks: ProgressRange = "all", flatOnly = false) {
  return selectComparison({ report: buildRunningProgress(runs, through), weeks, metric: "pace", flatOnly });
}

describe("running progress", () => {
  it("uses a fixed benchmark for each band and one vote per run", () => {
    const varied = { ...recent[0], bands: { pace: { 150: 350, 155: 375 }, heartRate: { 375: 145 } } };
    const report = buildRunningProgress([...history, varied, run(2, 15), run(3, 60)], through);
    const pace = report.series.find((s) => s.metric === "pace");
    expect(pace?.points.at(-1)).toEqual({ count: 3, bands: 2, value: 20 });
    expect(report.series.find((s) => s.metric === "heartRate")?.points.at(-1)).toEqual({
      count: 3,
      bands: 2,
      value: 10,
    });
    expect(pace?.points[0]?.value).toBe(0);
    expect(comparison([...history, run(1, -10), run(2, -15), run(3, -30)])?.recent?.value).toBe(-15);
  });

  it("requires five runs per band on both sides of the benchmark, then three runs and two bands per point", () => {
    expect(comparison([...baseline.slice(1), ...later, ...recent])).toBeUndefined();
    expect(comparison([...baseline, ...recent])).toBeUndefined();
    const single = recent.map((r) => ({ ...r, bands: { pace: { 150: 350 }, heartRate: {} } }));
    expect(comparison([...history, ...single])?.recent).toBeNull();
    expect(comparison([...history, ...recent.slice(1)])?.recent).toBeNull();
  });

  it("includes exactly 112 days, keeps gaps and distinguishes incomplete from unusable recordings", () => {
    const runs = [...history, run(111, 8), run(8, 10), run(0, 20), run(112, 60), run(-1, 20)];
    expect(comparison(runs)?.recent).toEqual({ count: 3, bands: 2, value: 10 });
    expect(comparison([...runs, { ...run(2), bands: null }])?.recent).toBeNull();
    expect(comparison([...runs, { ...run(2), bands: { pace: {}, heartRate: {} } }])?.recent?.count).toBe(3);
    expect(comparison(runs)?.points).toContain(null);
  });

  it("trims isolated early data, keeps the full window when zooming, and filters terrain independently", () => {
    const runs = [...history, ...recent.slice(1), { ...recent[0], flat: false }, run(940), run(941), run(942)];
    const all = comparison(runs);
    expect(all?.points.length).toBe(55);
    expect(all?.earlier?.count).toBe(5);
    for (const weeks of [24, 52, 104] as const) {
      expect(comparison(runs, weeks)?.points).toEqual(all?.points.slice(-(weeks / 2 + 1)));
    }
    expect(comparison(runs, "all", true)?.recent).toBeNull();
    expect(comparison(runs)?.recent?.count).toBe(3);
  });

  it("strips private fields even if they enter the cached report", () => {
    const report = buildRunningProgress([...history, ...recent], through);
    const data = structuredClone(report);
    const point = data.series[0].points.at(-1);
    expect(point).toBeTruthy();
    if (point) Object.assign(point, { stravaId: 123, stream: [1, 2], runs: ["secret"], slug: "secret" });
    expect(RunningProgressSchema.parse({ ...data, activities: ["secret"] })).toEqual(report);
    expect(JSON.stringify(report)).not.toMatch(/streamPath|meters|beats|stravaId|fingerprint|routeSvgPaths|heartrate/);
  });
});

it("formats calendar dates in UTC and distinguishes gains, losses and zero", () => {
  expect(formatRunDate("2026-03-01", 4)).toBe("Feb 1, 2026");
  expect(formatRunValue("pace", 12.5)).toBe("12.5 s/km faster");
  expect(formatRunValue("heartRate", -1.2)).toBe("1.2 bpm higher");
  expect(formatRunValue("pace", 0)).toBe("0 s/km");
});
