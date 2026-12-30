import { get, put } from "@vercel/blob";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createZoneReader } from "./strava";
import { syncZoneHistory, zoneEntry, type ZoneHistory } from "./zone-store";

vi.mock("@vercel/blob", () => ({ get: vi.fn(), put: vi.fn() }));
vi.mock(import("./strava"), async (importOriginal) => ({
  ...(await importOriginal()),
  createZoneReader: vi.fn(),
}));

const zone = { min: 124, max: 153, time: 610 };
const totals = { seconds: 600, meters: 1600, beats: 1420 };

function activity(stravaId: number) {
  return {
    stravaId,
    sport_type: "Run" as const,
    has_heartrate: true,
    distance: 4000,
    moving_time: 1500,
    listFingerprint: "4000:1500",
  };
}

function mockHistory(history: ZoneHistory | null) {
  vi.mocked(get).mockImplementation(async () => {
    if (!history) return null;
    return {
      statusCode: 200,
      stream: new Blob([JSON.stringify(history)]).stream(),
      blob: { etag: "version-tag" },
    } as NonNullable<Awaited<ReturnType<typeof get>>>;
  });
  const reader = { zoneForRun: vi.fn().mockResolvedValue(zone), totalsForRun: vi.fn().mockResolvedValue(totals) };
  vi.mocked(createZoneReader).mockResolvedValue(reader);
  return reader;
}

describe("private Zone 2 history", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  it("uses each run’s own zone and resumes a limited batch without dropping work", async () => {
    const reader = mockHistory(null);
    const olderZone = { min: 126, max: 156, time: 640 };
    reader.zoneForRun.mockResolvedValueOnce(zone).mockResolvedValueOnce(olderZone);
    const runs = Array.from({ length: 14 }, (_, index) => activity(index + 10));
    const first = await syncZoneHistory([
      { ...activity(1), sport_type: "Ride" },
      { ...activity(2), has_heartrate: false },
      ...runs,
    ]);
    expect(reader.zoneForRun).toHaveBeenCalledTimes(12);
    expect(reader.totalsForRun).toHaveBeenCalledWith(10, zone);
    expect(reader.totalsForRun).toHaveBeenCalledWith(11, olderZone);
    expect(zoneEntry(runs[1], first)?.zone).toEqual(olderZone);
    expect(reader.totalsForRun).toHaveBeenCalledTimes(12);
    expect(zoneEntry(runs[0], first)?.totals).toEqual(totals);
    expect(zoneEntry(runs[12], first)).toBeUndefined();
    const next = mockHistory(first);
    const complete = await syncZoneHistory(runs);
    expect(next.zoneForRun).toHaveBeenCalledTimes(2);
    expect(next.totalsForRun).toHaveBeenCalledTimes(2);
    expect(next.totalsForRun).toHaveBeenCalledWith(23, zone);
    expect(Object.keys(complete?.runs ?? {})).toHaveLength(14);
  });

  it("invalidates edits, prunes removed runs, and remembers runs with zero time in the zone", async () => {
    const saved = { fingerprint: "4000:1500", zone, totals };
    const reader = mockHistory({
      version: 2,
      runs: { "1": saved, "2": saved, "3": { ...saved, totals: null }, "4": saved },
    });
    const updated = await syncZoneHistory([
      { ...activity(1), listFingerprint: "4100:1540" },
      { ...activity(2), has_heartrate: false },
      activity(3),
    ]);
    expect(reader.totalsForRun).toHaveBeenCalledExactlyOnceWith(1, zone);
    expect(updated?.runs).toEqual({ "1": { fingerprint: "4100:1540", zone, totals }, "3": { ...saved, totals: null } });
    expect(zoneEntry(activity(1), updated)).toBeUndefined();
    expect(put).toHaveBeenCalledWith(
      "workouts-zone2-v2.json",
      expect.any(String),
      expect.objectContaining({ ifMatch: "version-tag", access: "private" }),
    );
  });

  it("skips streams for a missing zone or zero seconds and keeps processing later runs", async () => {
    const reader = mockHistory(null);
    reader.zoneForRun.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...zone, time: 0 });
    const first = await syncZoneHistory([activity(1), activity(2), activity(3)]);
    expect(reader.totalsForRun).toHaveBeenCalledExactlyOnceWith(3, zone);
    expect(zoneEntry(activity(1), first)).toMatchObject({ zone: null, totals: null });
    expect(zoneEntry(activity(2), first)).toMatchObject({ zone: { time: 0 }, totals: null });
    const next = mockHistory(first);
    await syncZoneHistory([activity(1), activity(2), activity(3)]);
    expect(next.zoneForRun).not.toHaveBeenCalled();
  });

  it("persists completed work on rate limits and resumes without retrying already measured runs", async () => {
    const reader = mockHistory(null);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    reader.totalsForRun.mockResolvedValueOnce(totals).mockRejectedValueOnce(new Error("429"));
    const activities = [activity(1), activity(2), activity(3)];
    const first = await syncZoneHistory(activities);
    expect(Object.keys(first?.runs ?? {})).toEqual(["1"]);
    expect(put).toHaveBeenCalledTimes(1);
    const retry = mockHistory(first);
    const second = await syncZoneHistory(activities);
    expect(retry.totalsForRun).toHaveBeenCalledTimes(2);
    expect(Object.keys(second?.runs ?? {})).toEqual(["1", "2", "3"]);
  });

  it("does not fetch data or overwrite a malformed snapshot", async () => {
    vi.mocked(get).mockResolvedValue({
      statusCode: 200,
      stream: new Blob(["{}"]).stream(),
      blob: { etag: "tag" },
    } as NonNullable<Awaited<ReturnType<typeof get>>>);
    await expect(syncZoneHistory([activity(1)])).rejects.toThrow();
    expect(createZoneReader).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });
});
