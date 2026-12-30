import { z } from "zod";

export const HeartRateRangeSchema = z
  .object({ min: z.int().positive(), max: z.int().positive() })
  .refine(({ min, max }) => min < max);
export const ActivityZoneSchema = HeartRateRangeSchema.safeExtend({ time: z.int().nonnegative() });
export type HeartRateRange = z.infer<typeof HeartRateRangeSchema>;

const SampleSeries = z.object({ data: z.array(z.number()) });
const StreamSchema = z.object({
  time: SampleSeries,
  velocity_smooth: SampleSeries,
  heartrate: SampleSeries,
  moving: z.object({ data: z.array(z.boolean()) }),
});

export const ZoneTotalsSchema = z.object({
  seconds: z.number().positive(),
  meters: z.number().positive(),
  beats: z.number().positive(),
});
export type ZoneTotals = z.infer<typeof ZoneTotalsSchema>;

export const ZoneMeasurementSchema = z.object({
  zone: ActivityZoneSchema.nullable(),
  totals: ZoneTotalsSchema.nullable(),
});
export type ZoneMeasurement = z.infer<typeof ZoneMeasurementSchema>;

export function measureZonePace(streams: unknown, zone: HeartRateRange): ZoneTotals | null {
  const parsed = StreamSchema.safeParse(streams);
  if (!parsed.success) return null;
  const { time, velocity_smooth: speed, heartrate, moving } = parsed.data;
  const length = time.data.length;
  if ([speed, heartrate, moving].some((stream) => stream.data.length !== length)) return null;

  let seconds = 0;
  let meters = 0;
  let beats = 0;
  const inZone = (hr: number) => hr >= zone.min && hr <= zone.max;
  for (let i = 1; i < length; i++) {
    // Both ends must qualify. Don't bridge stops, zone transitions or long gaps in recording.
    if (!moving.data[i - 1] || !moving.data[i]) continue;
    const before = heartrate.data[i - 1];
    const after = heartrate.data[i];
    if (!inZone(before) || !inZone(after)) continue;
    const elapsed = time.data[i] - time.data[i - 1];
    // Cumulative distance can jump when a recording resumes. Use Strava’s smoothed speed in m/s.
    const velocity = speed.data[i];
    if (elapsed <= 0 || elapsed > 10 || velocity < 0) continue;
    seconds += elapsed;
    meters += velocity * elapsed;
    beats += ((before + after) / 2) * (elapsed / 60);
  }
  if (!seconds || !meters) return null;
  return ZoneTotalsSchema.parse({ seconds, meters, beats });
}
