import { createServer } from "node:http";
import { Redis } from "ioredis";
import { redisGrantStore } from "@fanout/core/media";
import { createMediaServer } from "./server";

const port = Number(process.env.MEDIA_PORT ?? 3100);
// Health lives on its own loopback-only listener, so it is never reachable through the public port or a tunnel.
const healthPort = Number(process.env.MEDIA_HEALTH_PORT ?? 3101);
const uploadRoot = process.env.UPLOAD_DIR ?? "/data/uploads";

const redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: 2 });
redis.on("error", (e) => console.error("[media] redis:", e.message));

const media = createMediaServer({
  store: redisGrantStore(redis),
  uploadRoot,
  log: (line) => console.log(`[media] ${line}`),
});
media.listen(port, "0.0.0.0", () => console.log(`[media] serving /media/<token> on :${port}`));

const health = createServer((req, res) => {
  if (req.url !== "/health") return void res.writeHead(404).end();
  redis
    .ping()
    .then(() => res.writeHead(200, { "content-type": "application/json" }).end('{"status":"ok","service":"media"}'))
    .catch(() => res.writeHead(503, { "content-type": "application/json" }).end('{"status":"redis_unavailable","service":"media"}'));
});
health.listen(healthPort, "127.0.0.1");

function shutdown() {
  media.close();
  health.close();
  redis.disconnect();
  setTimeout(() => process.exit(0), 500).unref();
}
for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, shutdown);
