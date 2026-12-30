import { describe, expect, it } from "vitest";

import { measureZonePace } from "./zone-pace";

const zone = { min: 124, max: 153 };

function samples(hr: number[], time?: number[], distance?: number[], moving?: boolean[]) {
  return {
    time: { data: time ?? hr.map((_, i) => i) },
    distance: { data: distance ?? hr.map((_, i) => i * 3) },
    heartrate: { data: hr },
    moving: { data: moving ?? hr.map(() => true) },
  };
}

describe("measuring Zone 2", () => {
  it("includes the limits but excludes intervals crossing either boundary", () => {
    const value = measureZonePace(samples([123, 124, 153, 154, 144, 145]), zone);
    expect(value).toMatchObject({ seconds: 2, meters: 6 });
    expect(value?.beats).toBeCloseTo((124 + 153 + 144 + 145) / 120);
  });

  it("integrates time and beats over irregular intervals and skips pauses, gaps and backwards samples", () => {
    const stream = samples(
      [130, 140, 145, 145, 140, 150, 150, 150, 150],
      [0, 2, 4, 7, 10, 20, 31, 31, 33],
      [0, 8, 12, 17, 26, 56, 86, 87, 0],
      [true, true, false, true, true, true, true, true, true],
    );
    const value = measureZonePace(stream, zone);
    expect(value).toMatchObject({ seconds: 15, meters: 47 });
    expect(value?.beats).toBeCloseTo((2 * 135 + 3 * 142.5 + 10 * 145) / 60);
  });

  it("does not invent pace from absent or mismatched streams, stationary time or zero time in zone", () => {
    for (const stream of [
      null,
      {},
      samples([140, 142], [0]),
      samples([140, 142], [0, 2], [0, 0]),
      samples([160, 175]),
      samples([127]),
    ]) {
      expect(measureZonePace(stream, zone)).toBeNull();
    }
  });
});
