/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "standalone",
  transpilePackages: ["@fanout/core"],
  // Loaded from node_modules at runtime (BullMQ reads Lua scripts from disk; Prisma ships native engines).
  serverExternalPackages: ["bullmq", "ioredis", "@prisma/client"],
  // Monorepo: let the standalone build trace files from the repository root.
  outputFileTracingRoot: new URL("../../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"),
};
export default nextConfig;
