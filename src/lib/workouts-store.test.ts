import { get, list, put } from "@vercel/blob";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createActivityReader, fetchActivityDetail, fetchAllPublicActivities, sanitizeActivity } from "./strava";
import {
  loadRunningProgress,
  loadWorkoutsForSite,
  selectSiteActivities,
  storedToActivityDetail,
  syncWorkoutsStore,
} from "./workouts-store";

vi.mock("@vercel/blob", () => ({ get: vi.fn(), put: vi.fn(), list: vi.fn(), del: vi.fn() }));
vi.mock(import("./strava"), async (importOriginal) => ({
  ...(await importOriginal()),
  fetchAllPublicActivities: vi.fn(),
  fetchActivityDetail: vi.fn(),
  createActivityReader: vi.fn(),
}));

const now = new Date("2026-11-21T12:00:00Z");

function mockBlobs(blobs: Map<string, string>) {
  const archives = new Map<string, Blob>();
  vi.mocked(list).mockImplementation(
    async () =>
      ({
        blobs: [...archives.keys()].map((pathname) => ({ pathname })),
        hasMore: false,
      }) as Awaited<ReturnType<typeof list>>,
  );
  vi.mocked(get).mockImplementation(async (path) => {
    const body = archives.get(path) ?? blobs.get(path);
    if (!body) return null;
    return { statusCode: 200, stream: new Blob([body]).stream(), blob: { etag: "test-tag" } } as NonNullable<
      Awaited<ReturnType<typeof get>>
    >;
  });
  vi.mocked(put).mockImplementation(async (path, body) => {
    if (body instanceof Uint8Array) archives.set(path, new Blob([new Uint8Array(body)]));
    else blobs.set(path, String(body));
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

  it("only loads prepared reports on page visits and reuses private streams on later syncs", async () => {
    vi.stubEnv("BLOB_READ_WRITE_TOKEN", "test");
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const updatedAt = now.toISOString();
    const summaries = [2, 4, 6, 8, 10, 380, 382, 384, 386, 388].map((days) => ({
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

    expect(await loadRunningProgress()).toBeNull();
    expect(await loadWorkoutsForSite()).toEqual({ activities: [], bestEfforts: null });
    blobs.set("workouts-progress-v7.json", JSON.stringify({ version: 5, through: "2026-11-20", series: [] }));
    expect(await loadRunningProgress()).toBeNull();
    expect(vi.mocked(get).mock.calls.map(([path]) => path)).toEqual([
      "workouts-progress-v7.json",
      "workouts-site.json",
      "workouts-progress-v7.json",
    ]);
    expect(list).not.toHaveBeenCalled();
    expect(put).not.toHaveBeenCalled();

    vi.mocked(fetchAllPublicActivities).mockResolvedValue(summaries);
    const zoneForRun = vi.fn().mockResolvedValue({ min: 124, max: 153, time: 710 });
    const streamsForActivity = vi.fn().mockResolvedValue({
      time: { data: Array.from({ length: 121 }, (_, i) => 10 * i) },
      velocity_smooth: { data: Array.from({ length: 121 }, (_, i) => (i <= 90 ? 2.5 : 2)) },
      heartrate: { data: Array.from({ length: 121 }, (_, i) => (i <= 90 ? 140 : 150)) },
      moving: { data: Array(121).fill(true) },
      altitude: { data: Array(121).fill(10) },
    });
    vi.mocked(createActivityReader).mockReturnValue({ zoneForRun, streamsForActivity });
    await syncWorkoutsStore();
    expect(zoneForRun).toHaveBeenCalledTimes(10);
    expect(streamsForActivity).toHaveBeenCalledTimes(10);
    expect(put).toHaveBeenCalledWith(
      "workouts-zone2-v2.json",
      expect.any(String),
      expect.objectContaining({ access: "private", addRandomSuffix: false }),
    );
    expect(put).toHaveBeenCalledWith(
      "workouts-progress-v7.json",
      expect.any(String),
      expect.objectContaining({ access: "private" }),
    );
    vi.mocked(get).mockClear();
    const report = await loadRunningProgress();
    expect(report?.series.find((s) => s.metric === "pace")?.points.at(-1)).toMatchObject({
      value: 0,
      count: 5,
      bands: 2,
    });
    expect(blobs.get("workouts-progress-v7.json")).not.toMatch(
      /stravaId|listFingerprint|fingerprint|routeSvgPaths|activities|slug|beats|meters/,
    );
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith("workouts-progress-v7.json", { access: "private" });
    const site = await loadWorkoutsForSite();
    expect(Object.keys(site)).toEqual(["activities", "bestEfforts"]);
    const detail = storedToActivityDetail({ ...activities[0], listFingerprint: "sensitive" });
    expect(JSON.stringify({ site, detail })).not.toMatch(
      /stravaId|listFingerprint|runBestEfforts|zoneMeasurement|sensitive/,
    );
    expect(blobs.get("workouts-site.json")).not.toContain("zoneTotals");
    blobs.delete("workouts-progress-v7.json");
    expect(await loadRunningProgress()).toBeNull();
    vi.mocked(get).mockClear();
    await syncWorkoutsStore();
    expect(vi.mocked(get).mock.calls.some(([path]) => path.startsWith("activity-streams/v1/"))).toBe(false);
    expect(streamsForActivity).toHaveBeenCalledTimes(10);
    expect(zoneForRun).toHaveBeenCalledTimes(10);
    expect(await loadRunningProgress()).toEqual(report);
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
    const zoneForRun = vi.fn();
    const streamsForActivity = vi.fn().mockResolvedValue({ time: { data: [0, 1] } });
    vi.mocked(createActivityReader).mockReturnValue({ zoneForRun, streamsForActivity });
    vi.mocked(fetchActivityDetail).mockImplementation(async (id) => summaries[id - 1]);
    const synced = await syncWorkoutsStore();
    expect(synced.backfillComplete).toBe(false);
    expect((await loadWorkoutsForSite()).bestEfforts).toEqual({ km5: 1500 });
    expect(zoneForRun).not.toHaveBeenCalled();
    expect(streamsForActivity).toHaveBeenCalledTimes(20);
  });
});
