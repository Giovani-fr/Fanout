import { createServer } from "node:http";
import { DelayedError, Worker, type Job } from "bullmq";
import {
  APP_NAME,
  PUBLISH_QUEUE,
  decrypt,
  encrypt,
  getAdapter,
  redisConnection,
  type PublishJobData,
} from "@fanout/core";
import { processTarget } from "./publish";
import { prismaStore } from "./store";

const port = Number(process.env.WORKER_HEALTH_PORT ?? 3001);
const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 2);

const worker = new Worker<PublishJobData>(
  PUBLISH_QUEUE,
  async (job: Job<PublishJobData>, token?: string) => {
    const isLastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);
    const outcome = await processTarget(
      job.data.targetId,
      { store: prismaStore, getAdapter: (p) => getAdapter(p as never), encrypt, decrypt },
      { isLastAttempt },
    );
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
  await worker.close();
  server.close(() => process.exit(0));
}
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, shutdown);
