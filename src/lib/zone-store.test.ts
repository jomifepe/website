import { get, put } from "@vercel/blob";
import { afterEach, describe, expect, it, vi } from "vitest";

import { readActivityStreams } from "./activity-streams";
import { syncZoneHistory, zoneEntry, type ZoneHistory } from "./zone-store";

vi.mock("@vercel/blob", () => ({ get: vi.fn(), put: vi.fn() }));
vi.mock("./activity-streams", () => ({ readActivityStreams: vi.fn() }));

const paths = new Map(Array.from({ length: 30 }, (_, i) => [i, String(i)] as const));
const zone = { min: 124, max: 153, time: 610 };
const totals = { seconds: 10, meters: 30, beats: 24 };
const samples = {
  time: { data: [0, 10] },
  moving: { data: [true, true] },
  heartrate: { data: [144, 144] },
  velocity_smooth: { data: [3, 3] },
};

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
  vi.mocked(readActivityStreams).mockResolvedValue(samples);
  return { zoneForRun: vi.fn().mockResolvedValue(zone) };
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
    const first = await syncZoneHistory(
      [{ ...activity(1), sport_type: "Ride" }, { ...activity(2), has_heartrate: false }, ...runs],
      paths,
      reader,
    );
    expect(reader.zoneForRun).toHaveBeenCalledTimes(12);
    expect(readActivityStreams).toHaveBeenCalledWith("10");
    expect(readActivityStreams).toHaveBeenCalledWith("11");
    expect(zoneEntry(runs[1], first)?.zone).toEqual(olderZone);
    expect(readActivityStreams).toHaveBeenCalledTimes(12);
    expect(zoneEntry(runs[0], first)?.totals).toEqual(totals);
    expect(zoneEntry(runs[12], first)).toBeUndefined();
    const next = mockHistory(first);
    const complete = await syncZoneHistory(runs, paths, next);
    expect(next.zoneForRun).toHaveBeenCalledTimes(2);
    expect(readActivityStreams).toHaveBeenCalledTimes(14);
    expect(next.zoneForRun).toHaveBeenCalledWith(23);
    expect(Object.keys(complete?.runs ?? {})).toHaveLength(14);
  });

  it("invalidates edits, prunes removed runs, and remembers runs with zero time in the zone", async () => {
    const saved = { fingerprint: "4000:1500", zone, totals };
    const reader = mockHistory({
      version: 2,
      runs: { "1": saved, "2": saved, "3": { ...saved, totals: null }, "4": saved },
    });
    const updated = await syncZoneHistory(
      [{ ...activity(1), listFingerprint: "4100:1540" }, { ...activity(2), has_heartrate: false }, activity(3)],
      paths,
      reader,
    );
    expect(reader.zoneForRun).toHaveBeenCalledExactlyOnceWith(1);
    expect(updated?.runs).toEqual({
      "1": { fingerprint: "4100:1540", zone, totals, streamPath: "1" },
      "3": { ...saved, totals: null, streamPath: "3" },
    });
    expect(zoneEntry(activity(1), updated)).toBeUndefined();
    expect(put).toHaveBeenCalledWith(
      "workouts-zone2-v2.json",
      expect.any(String),
      expect.objectContaining({ ifMatch: "version-tag", access: "private" }),
    );
  });

  it("skips pace for a missing zone or zero seconds and keeps processing later runs", async () => {
    const reader = mockHistory(null);
    reader.zoneForRun.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...zone, time: 0 });
    const first = await syncZoneHistory([activity(1), activity(2), activity(3)], paths, reader);
    expect(zoneEntry(activity(3), first)?.totals).toEqual(totals);
    expect(zoneEntry(activity(1), first)).toMatchObject({ zone: null, totals: null });
    expect(zoneEntry(activity(2), first)).toMatchObject({ zone: { time: 0 }, totals: null });
    const next = mockHistory(first);
    await syncZoneHistory([activity(1), activity(2), activity(3)], paths, next);
    expect(next.zoneForRun).not.toHaveBeenCalled();
  });

  it("persists completed work on rate limits and resumes without retrying already measured runs", async () => {
    const reader = mockHistory(null);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    reader.zoneForRun.mockResolvedValueOnce(zone).mockRejectedValueOnce(new Error("429"));
    const activities = [activity(1), activity(2), activity(3)];
    const first = await syncZoneHistory(activities, paths, reader);
    expect(Object.keys(first?.runs ?? {})).toEqual(["1"]);
    expect(put).toHaveBeenCalledTimes(1);
    const retry = mockHistory(first);
    const second = await syncZoneHistory(activities, paths, retry);
    expect(retry.zoneForRun).toHaveBeenCalledTimes(2);
    expect(Object.keys(second?.runs ?? {})).toEqual(["1", "2", "3"]);
  });

  it("reuses prior totals, recalculates edits and leaves absent streams pending", async () => {
    const saved = { fingerprint: "4000:1500", zone, totals };
    const reader = mockHistory({ version: 2, runs: { "1": saved, "2": { ...saved, streamPath: "old" } } });
    const result = await syncZoneHistory([activity(1), activity(2), activity(32)], paths, reader);
    expect(reader.zoneForRun).toHaveBeenCalledExactlyOnceWith(2);
    expect(readActivityStreams).toHaveBeenCalledExactlyOnceWith("2");
    expect(result?.runs["1"]?.streamPath).toBe("1");
    expect(result?.runs["32"]).toBeUndefined();
  });

  it("does not fetch data or overwrite a malformed snapshot", async () => {
    vi.mocked(get).mockResolvedValue({
      statusCode: 200,
      stream: new Blob(["{}"]).stream(),
      blob: { etag: "tag" },
    } as NonNullable<Awaited<ReturnType<typeof get>>>);
    await expect(syncZoneHistory([activity(1)], paths, { zoneForRun: vi.fn() })).rejects.toThrow();
    expect(readActivityStreams).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();
  });
});
