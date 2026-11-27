import { createServer } from "node:http";
import { APP_NAME } from "@fanout/core";

const port = Number(process.env.WORKER_HEALTH_PORT ?? 3001);

// Minimal health endpoint so Docker can tell the worker is alive.
const server = createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok", service: "worker" }));
    return;
  }
  res.writeHead(404).end();
});

server.listen(port, () => console.log(`[worker] ${APP_NAME} worker up, health on :${port}`));

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
