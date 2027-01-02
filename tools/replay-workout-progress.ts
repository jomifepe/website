import { readStreamCatalog } from "~/lib/activity-streams";
import { replayRunningProgress } from "~/lib/workouts-store";

// Read-only by default. Seed the new versioned report from private storage without calling Strava.
const args = process.argv.slice(2);
const save = args.includes("--save");
const through = args.find((arg) => arg !== "--save") ?? new Date().toISOString().slice(0, 10);
const catalog = await readStreamCatalog();
if (!catalog) throw new Error("Missing activity catalog");
const report = await replayRunningProgress({ catalog, through, save });
process.stdout.write(JSON.stringify(report) + "\n");
