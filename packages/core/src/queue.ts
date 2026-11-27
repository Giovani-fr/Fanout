import { Queue, type ConnectionOptions, type JobsOptions } from "bullmq";

export const PUBLISH_QUEUE = "publish";
/** Attempts per job (exponential backoff). Quota waits are scheduled separately and do not use these. */
export const PUBLISH_ATTEMPTS = 5;
export const PUBLISH_BACKOFF_MS = 30_000;

export interface PublishJobData {
  targetId: string;
}

/** Plain options (not a shared ioredis instance) so web and worker can use their own BullMQ copies. */
export function redisConnection(): ConnectionOptions {
  const url = new URL(process.env.REDIS_URL ?? "redis://localhost:6379");
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username || undefined,
    password: url.password || undefined,
    db: url.pathname.length > 1 ? Number(url.pathname.slice(1)) : undefined,
    maxRetriesPerRequest: null, // required by BullMQ workers
  };
}

const g = globalThis as unknown as { publishQueue?: Queue<PublishJobData> };

export function getPublishQueue(): Queue<PublishJobData> {
  g.publishQueue ??= new Queue<PublishJobData>(PUBLISH_QUEUE, { connection: redisConnection() });
  return g.publishQueue;
}

export function publishJobOptions(runAt?: Date | null, now = Date.now()): JobsOptions {
  return {
    delay: runAt ? Math.max(0, runAt.getTime() - now) : 0,
    attempts: PUBLISH_ATTEMPTS,
    backoff: { type: "exponential", delay: PUBLISH_BACKOFF_MS },
    removeOnComplete: 200,
    removeOnFail: 500,
  };
}

/** Queues one publication. `runAt` schedules it for later. */
export async function enqueuePublish(targetId: string, runAt?: Date | null): Promise<void> {
  await getPublishQueue().add("publish", { targetId }, publishJobOptions(runAt));
}
