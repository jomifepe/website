import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { loadActivityDetailBySlug, loadRunningProgress, loadWorkoutsForSite } from "./workouts-store";

export const getActivities = createServerFn({ method: "GET" }).handler(async () => loadWorkoutsForSite());

export const getRunningProgress = createServerFn({ method: "GET" }).handler(async () => {
  try {
    return await loadRunningProgress();
  } catch {
    // A missing or malformed progress report shouldn't prevent the regular workout log from loading.
    console.warn("Could not load running progress");
    return null;
  }
});

export const getActivityDetailBySlug = createServerFn({ method: "GET" })
  .validator(z.object({ slug: z.string().min(1) }))
  .handler(async ({ data }) => loadActivityDetailBySlug(data.slug));
