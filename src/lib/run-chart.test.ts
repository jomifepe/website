import { describe, expect, it } from "vitest";

import { plotRuns } from "./run-chart";

function point(value: number) {
  return { count: 8, bands: 3, value };
}

describe("running charts", () => {
  it("places positive gains above zero for both metrics", () => {
    const plot = plotRuns([point(-10), point(0), point(10)]);
    expect(plot?.samples).toMatchObject([
      { x: 0, y: 100 },
      { x: 50, y: 50 },
      { x: 100, y: 0 },
    ]);
  });

  it("keeps the dates of missing periods and draws disconnected lines and fills", () => {
    const plot = plotRuns([null, point(380), null, point(360), point(370)]);
    expect(plot?.samples.map(({ x }) => x)).toEqual([25, 75, 100]);
    expect(plot?.samples.map(({ isolated }) => isolated)).toEqual([true, false, false]);
    expect(plot?.line.match(/M/g)).toHaveLength(2);
    expect(plot?.area.match(/Z/g)).toHaveLength(2);
  });

  it("keeps a flat series centered with distinct tick labels and skips empty charts", () => {
    const plot = plotRuns([point(0), point(0)]);
    expect(plot?.samples.map(({ y }) => y)).toEqual([50, 50]);
    expect(plot?.ticks.map(({ value }) => value)).toEqual([-0.1, 0, 0.1]);
    expect(plotRuns([null, null])).toBeUndefined();
  });
});
