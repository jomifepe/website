import { describe, expect, it } from "vitest";

import { plotRuns } from "./run-chart";

function point(pace: number, efficiency = 1.09) {
  return { count: 8, pace, heartRate: 148, efficiency };
}

describe("running charts", () => {
  it("places faster paces and longer distances per beat higher on both charts", () => {
    const points = [point(390, 1.05), point(370, 1.09)];
    for (const metric of ["pace", "efficiency"] as const) {
      const plot = plotRuns(points, metric);
      expect(plot?.samples).toMatchObject([
        { x: 0, y: 100 },
        { x: 100, y: 0 },
      ]);
    }
  });

  it("keeps the dates of missing periods and draws disconnected lines and fills", () => {
    const plot = plotRuns([null, point(380), null, point(360), point(370)], "pace");
    expect(plot?.samples.map(({ x }) => x)).toEqual([25, 75, 100]);
    expect(plot?.samples.map(({ isolated }) => isolated)).toEqual([true, false, false]);
    expect(plot?.line.match(/M/g)).toHaveLength(2);
    expect(plot?.area.match(/Z/g)).toHaveLength(2);
  });

  it("keeps a flat series centered with distinct tick labels and skips empty charts", () => {
    const plot = plotRuns([point(380), point(380)], "efficiency");
    expect(plot?.samples.map(({ y }) => y)).toEqual([50, 50]);
    expect(plot?.ticks.map(({ value }) => value)).toEqual([1.08, 1.09, 1.1]);
    expect(plotRuns([null, null], "pace")).toBeUndefined();
  });
});
