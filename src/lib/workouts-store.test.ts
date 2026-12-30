import { get, put } from "@vercel/blob";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createZoneReader, fetchActivityDetail, fetchAllPublicActivities, sanitizeActivity } from "./strava";
import {
  loadRunningProgress,
  loadWorkoutsForSite,
  selectSiteActivities,
  storedToActivityDetail,
  syncWorkoutsStore,
} from "./workouts-store";

vi.mock("@vercel/blob", () => ({ get: vi.fn(), put: vi.fn() }));
vi.mock(import("./strava"), async (importOriginal) => ({
  ...(await importOriginal()),
  fetchAllPublicActivities: vi.fn(),
  fetchActivityDetail: vi.fn(),
  createZoneReader: vi.fn(),
}));

const now = new Date("2026-11-21T12:00:00Z");

function mockBlobs(blobs: Map<string, string>) {
  vi.mocked(get).mockImplementation(async (path) => {
    const body = blobs.get(path);
    if (!body) return null;
    return { statusCode: 200, stream: new Blob([body]).stream(), blob: { etag: "test-tag" } } as NonNullable<
      Awaited<ReturnType<typeof get>>
    >;
  });
  vi.mocked(put).mockImplementation(async (path, body) => {
    blobs.set(path, String(body));
    return { pathname: path } as Awaited<ReturnType<typeof put>>;
  });
}

describe("selectSiteActivities", () => {
  it("keeps activities from the last 15 days and drops older ones", () => {
    const selected = selectSiteActivities(
      [
        { startDate: "2026-11-20" },
        { startDate: "2026-11-15" },
        { startDate: "2026-11-06" },
        { startDate: "2026-11-05" },
        { startDate: "2026-10-01" },
      ],
      now,
    );

    expect(selected.map((a) => a.startDate)).toEqual(["2026-11-20", "2026-11-15", "2026-11-06"]);
  });

  it("always keeps the two most recent so the home card is never empty", () => {
    const selected = selectSiteActivities(
      [{ startDate: "2026-09-01" }, { startDate: "2026-08-01" }, { startDate: "2026-07-01" }],
      now,
    );

    expect(selected.map((a) => a.startDate)).toEqual(["2026-09-01", "2026-08-01"]);
  });
});

describe("running progress storage", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetAllMocks();
    vi.unstubAllEnvs();
  });

  it("uses the current history before the first sync and reads just the report after that", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "test");
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const updatedAt = now.toISOString();
    const summaries = [2, 4, 6].map((days) => ({
      id: days,
      sport_type: "Run" as const,
      start_date_local: new Date(Date.now() - days * 86_400_000).toISOString(),
      distance: 5000,
      moving_time: 1500,
      total_elevation_gain: 25,
      average_heartrate: 150,
      private: false,
    }));
    const activities = summaries.map((summary) => ({
      ...sanitizeActivity(summary),
      stravaId: summary.id,
      runBestEfforts: {},
    }));
    const blobs = new Map([
      ["workouts.json", JSON.stringify({ version: 1, updatedAt, backfillComplete: true, activities })],
    ]);
    mockBlobs(blobs);

    const initial = await loadRunningProgress();
    expect(initial?.series.length).toBeGreaterThan(0);
    expect(initial?.version).toBe(6);
    blobs.set("workouts-progress-v6.json", JSON.stringify({ version: 5, through: "2026-11-20", series: [] }));
    expect(await loadRunningProgress()).toEqual(initial);
    expect(put).not.toHaveBeenCalled();

    vi.mocked(fetchAllPublicActivities).mockResolvedValue(summaries);
    const zoneForRun = vi.fn().mockResolvedValue({ min: 124, max: 153, time: 710 });
    const totalsForRun = vi.fn().mockResolvedValue({ seconds: 700, meters: 2000, beats: 1600 });
    vi.mocked(createZoneReader).mockResolvedValue({ zoneForRun, totalsForRun });
    await syncWorkoutsStore();
    expect(zoneForRun).toHaveBeenCalledTimes(3);
    expect(totalsForRun).toHaveBeenCalledTimes(3);
    expect(put).toHaveBeenCalledWith(
      "workouts-zone2-v2.json",
      expect.any(String),
      expect.objectContaining({ access: "private", addRandomSuffix: false }),
    );
    expect(put).toHaveBeenCalledWith(
      "workouts-progress-v6.json",
      expect.any(String),
      expect.objectContaining({ access: "private" }),
    );
    vi.mocked(get).mockClear();
    const report = await loadRunningProgress();
    expect(report?.series.find((s) => s.metric === "pace")?.points.at(-1)).toMatchObject({
      pace: 350,
      count: 3,
      zoneSeconds: 2130,
    });
    expect(blobs.get("workouts-progress-v6.json")).not.toMatch(
      /stravaId|listFingerprint|fingerprint|routeSvgPaths|activities|slug|beats|meters/,
    );
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith("workouts-progress-v6.json", { access: "private" });
    const site = await loadWorkoutsForSite();
    expect(Object.keys(site)).toEqual(["activities", "bestEfforts"]);
    const detail = storedToActivityDetail({ ...activities[0], listFingerprint: "sensitive" });
    expect(JSON.stringify({ site, detail })).not.toMatch(
      /stravaId|listFingerprint|runBestEfforts|zoneMeasurement|sensitive/,
    );
    expect(blobs.get("workouts-site.json")).not.toContain("zoneTotals");
    blobs.delete("workouts-progress-v6.json");
    expect(await loadRunningProgress()).toEqual(report);
    await syncWorkoutsStore();
    expect(totalsForRun).toHaveBeenCalledTimes(3);
    expect(createZoneReader).toHaveBeenCalledTimes(1);
    expect(vi.mocked(put).mock.calls.filter(([name]) => name === "workouts-zone2-v2.json")).toHaveLength(1);
  });

  it("keeps still-visible best efforts while newly discovered history is loading", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "test");
    const updatedAt = now.toISOString();
    const summaries = Array.from({ length: 50 }, (_, i) => ({
      id: i + 1,
      sport_type: "Run" as const,
      private: false,
      has_heartrate: false,
      distance: 5000,
      moving_time: 1500,
      total_elevation_gain: 0,
      start_date_local: new Date(now.getTime() - i * 86400000).toISOString(),
    }));
    const known = { ...sanitizeActivity(summaries[0]), stravaId: 1, runBestEfforts: { km5: 1500 } };
    const doc = { version: 1, updatedAt, activities: [known] };
    mockBlobs(
      new Map([
        ["workouts.json", JSON.stringify({ ...doc, backfillComplete: true })],
        ["workouts-site.json", JSON.stringify({ ...doc, bestEfforts: { km5: 1500, km10: 3400 } })],
      ]),
    );
    vi.mocked(fetchAllPublicActivities).mockResolvedValue(summaries);
    vi.mocked(fetchActivityDetail).mockImplementation(async (id) => summaries[id - 1]);
    const synced = await syncWorkoutsStore();
    expect(synced.backfillComplete).toBe(false);
    expect((await loadWorkoutsForSite()).bestEfforts).toEqual({ km5: 1500 });
    expect(createZoneReader).not.toHaveBeenCalled();
  });
});
