import { expect, it } from "vitest";

import { measureRunBands } from "./run-bands";

function streams() {
  const data = Array.from({ length: 121 }, (_, i) => 10 * i);
  return {
    time: { data },
    moving: { data: data.map(() => true) },
    heartrate: { data: data.map<number>((t) => (t < 600 ? 180 : 151)) },
    velocity_smooth: { data: data.map<number>((t) => (t <= 900 ? 2.5 : 2)) },
    altitude: { data: data.map(() => 0) },
  };
}

it("skips warm-up, matches in both directions and takes one median per band", () => {
  expect(measureRunBands(streams())).toEqual({ pace: { 150: 450 }, heartRate: { 405: 151, 495: 151 } });
});

it("does not bridge stops, missing HR, or gaps in recording", () => {
  const data = streams();
  data.moving.data[80] = false;
  data.heartrate.data[101] = 0;
  expect(measureRunBands(data)).toEqual({ pace: {}, heartRate: {} });
  const gap = streams();
  gap.time.data = gap.time.data.map<number>((t) => (t > 700 ? t + 20 : t));
  expect(measureRunBands(gap).pace).toEqual({});
});

it("rejects hills and intervals, and skips unavailable streams", () => {
  const data = streams();
  data.altitude.data[90] = 10;
  data.altitude.data[120] = 10;
  data.velocity_smooth.data[110] = 5;
  expect(measureRunBands(data).pace).toEqual({});
  expect(measureRunBands({ unavailable: true }).heartRate).toEqual({});
});
