import { gunzipSync } from "node:zlib";

import { del, get, list, put, type ListBlobResult } from "@vercel/blob";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  listStreamPaths,
  readActivityStreams,
  streamPath,
  syncActivityStreams,
  writeActivityStreams,
  writeStreamCatalog,
} from "./activity-streams";

vi.mock("@vercel/blob", () => ({ get: vi.fn(), put: vi.fn(), list: vi.fn(), del: vi.fn() }));

function summary(id: number) {
  return { id, distance: 3000, moving_time: 1020, elapsed_time: 1070, average_heartrate: 145 };
}

function page(paths: string[], cursor?: string) {
  return { blobs: paths.map((pathname) => ({ pathname })), cursor, hasMore: !!cursor } as ListBlobResult;
}

const training = { time: { data: [0, 1, 2] }, heartrate: { data: [140, 141, 142] } };

describe("private activity streams", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  it("round trips a compressed workout without requiring GPS, cadence or distance", async () => {
    const path = streamPath(summary(42));
    await writeActivityStreams(path, { ...training, latlng: { data: [[1, 2]] }, name: "secret" });
    expect(put).toHaveBeenCalledWith(path, expect.any(Uint8Array), {
      access: "private",
      addRandomSuffix: false,
      contentType: "application/gzip",
      allowOverwrite: false,
    });
    const data = vi.mocked(put).mock.calls[0][1];
    if (!(data instanceof Uint8Array)) throw new Error("Missing compressed stream");
    expect(JSON.parse(gunzipSync(data).toString())).toEqual(training);
    vi.mocked(get).mockResolvedValue({
      statusCode: 200,
      stream: new Blob([new Uint8Array(data)]).stream(),
    } as NonNullable<Awaited<ReturnType<typeof get>>>);
    expect(await readActivityStreams(path)).toEqual(training);
    expect(get).toHaveBeenCalledWith(path, { access: "private", useCache: false });
  });

  it("catalogs activity dates and sport types without storing route coordinates", async () => {
    const activity = {
      ...summary(1),
      sport_type: "Ride" as const,
      start_date_local: "2026-02-01T10:00:00Z",
      total_elevation_gain: 16,
      private: false,
      map: { summary_polyline: "secret" },
    };
    await writeStreamCatalog([activity]);
    const [path, bytes, options] = vi.mocked(put).mock.calls[0];
    if (!(bytes instanceof Uint8Array)) throw new Error("Missing stream catalog");
    expect(path).toBe("activity-streams/catalog-v1.json.gz");
    expect(options).toMatchObject({ access: "private", allowOverwrite: true });
    const content = gunzipSync(bytes).toString();
    expect(content).not.toContain("secret");
    expect(JSON.parse(content)).toMatchObject([
      { id: 1, sport_type: "Ride", start_date_local: activity.start_date_local },
    ]);
  });

  it("resumes from a paginated listing, refetches only changed inputs and prunes removed activities", async () => {
    const first = summary(1);
    const changed = { ...summary(2), average_heartrate: 149 };
    const deleted = streamPath(summary(3));
    const old = streamPath(summary(2));
    vi.mocked(list)
      .mockResolvedValueOnce(page([old, deleted], "next"))
      .mockResolvedValueOnce(page([streamPath(first)]));
    const reader = { streamsForActivity: vi.fn().mockResolvedValue(training) };
    const paths = await syncActivityStreams([first, changed], reader);
    expect(paths.get(2)).toBe(streamPath(changed));
    expect(list).toHaveBeenLastCalledWith({ prefix: "activity-streams/v1/", cursor: "next" });
    expect(reader.streamsForActivity).toHaveBeenCalledExactlyOnceWith(2);
    expect(del).toHaveBeenCalledExactlyOnceWith([old, deleted]);
    expect(get).not.toHaveBeenCalled();
  });

  it("stores missing-stream markers but leaves failed edits recoverable for the next sync", async () => {
    const edited = { ...summary(2), distance: 3100 };
    vi.mocked(list).mockResolvedValueOnce(page([streamPath(summary(2))]));
    const reader = {
      streamsForActivity: vi.fn().mockResolvedValueOnce({ unavailable: true }).mockRejectedValueOnce(new Error("429")),
    };
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const paths = await syncActivityStreams([summary(1), edited, summary(3)], reader);
    expect([...paths.keys()]).toEqual([1]);
    expect(put).toHaveBeenCalledTimes(1);
    expect(del).not.toHaveBeenCalled();
    vi.mocked(list).mockResolvedValueOnce(page([streamPath(summary(1)), streamPath(summary(2))]));
    reader.streamsForActivity.mockResolvedValue(training);
    const resumed = await syncActivityStreams([summary(1), edited, summary(3)], reader);
    expect(resumed.size).toBe(3);
    expect(reader.streamsForActivity.mock.calls.flat()).toEqual([1, 2, 2, 3]);
  });

  it("rejects malformed or incomplete data before writing or deleting anything", async () => {
    vi.mocked(list).mockResolvedValueOnce({ blobs: [], hasMore: true });
    await expect(listStreamPaths()).rejects.toThrow("Incomplete");
    await expect(writeActivityStreams(streamPath(summary(1)), { message: "oops" })).rejects.toThrow();
    expect(put).not.toHaveBeenCalled();
    expect(del).not.toHaveBeenCalled();
  });
});
