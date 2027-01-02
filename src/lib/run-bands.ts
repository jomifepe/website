import { z } from "zod";

import type { readActivityStreams } from "./activity-streams";

const BandValues = z.record(z.string(), z.number().positive());
export const RunBandsSchema = z.object({ pace: BandValues, heartRate: BandValues });
export type RunBands = z.infer<typeof RunBandsSchema>;

export function median(values: number[]) {
  values.sort((a, b) => a - b);
  return (values[Math.floor(values.length / 2)] + values[Math.floor((values.length - 1) / 2)]) / 2;
}

function bandMedians(groups: Record<number, number[]>) {
  return Object.fromEntries(Object.entries(groups).map(([key, values]) => [key, median(values)]));
}

type Streams = NonNullable<Awaited<ReturnType<typeof readActivityStreams>>>;

export function measureRunBands(streams: Streams): RunBands {
  const { time, velocity_smooth: speed, heartrate, moving, altitude } = streams;
  if (!time || !speed || !heartrate || !moving || !altitude) return { pace: {}, heartRate: {} };

  const pace: Record<number, number[]> = {};
  const heartRate: Record<number, number[]> = {};
  let warmup = 600;
  let start = 0;
  let seconds = 0;
  let distance = 0;
  let squaredSpeed = 0;
  let pulse = 0;
  for (let i = 1; i < time.data.length; i++) {
    const before = time.data[i - 1];
    const after = time.data[i];
    const dt = typeof before === "number" && typeof after === "number" ? after - before : 0;
    const velocity = speed.data[i];
    const first = heartrate.data[i - 1];
    const last = heartrate.data[i];
    // Never splice a block across stops, missing measurements or recording gaps.
    if (
      !moving.data[i - 1] ||
      !moving.data[i] ||
      dt <= 0 ||
      dt > 10 ||
      !first ||
      !last ||
      !velocity ||
      Math.min(first, last, velocity) <= 0
    ) {
      seconds = 0;
      continue;
    }
    if (warmup > 0) {
      warmup -= dt;
      continue;
    }
    if (!seconds) {
      start = i - 1;
      distance = squaredSpeed = pulse = 0;
    }
    seconds += dt;
    distance += velocity * dt;
    squaredSpeed += velocity ** 2 * dt;
    pulse += ((first + last) / 2) * dt;
    if (seconds < 300) continue;

    const mean = distance / seconds;
    const hr = pulse / seconds;
    const deviation = Math.sqrt(Math.max(0, squaredSpeed / seconds - mean ** 2));
    seconds = 0;
    const from = altitude.data[start];
    const to = altitude.data[i];
    // Compare steady five-minute stretches with at most 1% net grade and 10% speed variation.
    if (
      typeof from !== "number" ||
      typeof to !== "number" ||
      Math.abs(to - from) > distance * 0.01 ||
      deviation > mean * 0.1
    )
      continue;

    const secondsPerKm = 1000 / mean;
    (pace[5 * Math.round(hr / 5)] ??= []).push(secondsPerKm);
    (heartRate[15 * Math.round(secondsPerKm / 15)] ??= []).push(hr);
  }
  return { pace: bandMedians(pace), heartRate: bandMedians(heartRate) };
}
