import { createServer } from "node:http";
import { DelayedError, Worker, type Job } from "bullmq";
import {
  APP_NAME,
  PUBLISH_QUEUE,
  decrypt,
  encrypt,
  getAdapter,
  instagramAdapter,
  redisConnection,
  type PublishJobData,
} from "@fanout/core";
import { cleanupAfterPublish, runSweep, type CleanupDeps } from "./cleanup";
import { prismaCleanupStore } from "./cleanup-store";
import { processTarget } from "./publish";
import { prismaStore } from "./store";
import { checkTokens } from "./token-check";
import { prismaTokenCheckStore } from "./token-check-store";

const port = Number(process.env.WORKER_HEALTH_PORT ?? 3001);
const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 2);

const cleanupDeps: CleanupDeps = { store: prismaCleanupStore, uploadRoot: process.env.UPLOAD_DIR ?? "/data/uploads" };

const worker = new Worker<PublishJobData>(
  PUBLISH_QUEUE,
  async (job: Job<PublishJobData>, token?: string) => {
    const isLastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    const outcome = await processTarget(
      job.data.targetId,
      { store: prismaStore, getAdapter: (p) => getAdapter(p as never), encrypt, decrypt },
      { isLastAttempt },
    );
    if (outcome.type === "published") {
      // Cleanup problems must never turn a successful publication into a failed job.
      await cleanupAfterPublish(outcome.postId, cleanupDeps).catch((e) => console.warn("[cleanup] failed:", e instanceof Error ? e.message : e));
    }
    if (outcome.type !== "retry") return outcome.type;

    if (outcome.delayMs) {
      // Quota reset: park the job until then without burning an attempt.
      await job.moveToDelayed(Date.now() + outcome.delayMs, token);
      throw new DelayedError();
    }
    throw new Error(outcome.message); // BullMQ applies the exponential backoff
  },
  { connection: redisConnection(), concurrency },
);

worker.on("completed", (job, result) => console.log(`[worker] job ${job.id} ${result}`));
worker.on("failed", (job, err) => console.warn(`[worker] job ${job?.id} attempt failed: ${err.message}`));
worker.on("error", (err) => console.error("[worker] queue error:", err.message));

// "After N days" policy and abandoned uploads: sweep shortly after start, then hourly.
const sweep = () => runSweep(cleanupDeps).catch((e) => console.warn("[cleanup] sweep failed:", e instanceof Error ? e.message : e));
const firstSweep = setTimeout(sweep, 30_000);
const sweepTimer = setInterval(sweep, 60 * 60 * 1000);

// Instagram login: nothing to renew, but it stops working if the app is removed from the portfolio.
// Check twice a day; a rejected login shows up on the accounts screen and the home screen.
const verifyTokens = () =>
  checkTokens({ store: prismaTokenCheckStore, check: (t) => instagramAdapter.checkToken(t), decrypt })
    .then((r) => r.rejected + r.unreachable > 0 && console.log(`[tokens] instagram ok ${r.ok}, rejected ${r.rejected}, unreachable ${r.unreachable}`))
    .catch((e) => console.warn("[tokens] check failed:", e instanceof Error ? e.message : e));
const firstCheck = setTimeout(verifyTokens, 45_000);
const checkTimer = setInterval(verifyTokens, 12 * 60 * 60 * 1000);

// Minimal health endpoint so Docker can tell the worker is alive.
const server = createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(worker.isRunning() ? 200 : 503, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: worker.isRunning() ? "ok" : "stopped", service: "worker" }));
    return;
  }
  res.writeHead(404).end();
});

server.listen(port, () => console.log(`[worker] ${APP_NAME} worker up (concurrency ${concurrency}), health on :${port}`));

async function shutdown() {
  clearTimeout(firstSweep);
  clearInterval(sweepTimer);
  clearTimeout(firstCheck);
  clearInterval(checkTimer);
  await worker.close();
  server.close(() => process.exit(0));
}
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, shutdown);
