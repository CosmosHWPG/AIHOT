// Collection jobs: per-source fetch runs and body extraction before analysis.
import type { PgBoss } from "pg-boss";
import { collectSource, collectXShard, scheduleBirdSource } from "../sources/collect.ts";
import { checkMpAccount } from "../sources/mp.ts";
import { QUEUES, work } from "./queue.ts";
import { registerExtractionJobs } from "./content.ts";

export async function registerSourceJobs(boss: PgBoss) {
  await work(boss, QUEUES.fetchSource, { localConcurrency: Number(process.env.FETCH_CONCURRENCY || 8), pollingIntervalSeconds: 2 }, async (data, context) => {
    const result = await collectSource(data.sourceId, { force: data.force, ...(data.birdScheduled ? { expectedProvider: "bird" as const } : {}) });
    // Only a completed scheduled read hands off. Skips cannot spin on a busy profile or stale route;
    // the minute scheduler remains the recovery path. All next jobs still pass the normal gates.
    if (data.birdScheduled && result.status !== "skipped" && context) await scheduleBirdSource(context.id);
    return result;
  });
  // Each provider has its own shard and budget; SocialData also shares its budget with the reset monitor.
  await work(boss, QUEUES.fetchXShard, { localConcurrency: 2, pollingIntervalSeconds: 2 }, async (data) => {
    return collectXShard(data.key, data.sourceIds);
  });
  // Dajiala allows a few requests per second; two accounts at a time stays well under it.
  await work(boss, QUEUES.mpCheck, { localConcurrency: 2, pollingIntervalSeconds: 2 }, async (data) => {
    return checkMpAccount(data.sourceId, data.reason ?? "schedule");
  });
  await registerExtractionJobs(boss);
}
