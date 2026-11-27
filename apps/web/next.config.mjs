/** @type {import('next').NextConfig} */
const nextConfig = {
  transpilePackages: ["@fanout/core"],
  // Loaded from node_modules at runtime (BullMQ reads Lua scripts from disk; Prisma ships native engines).
  serverExternalPackages: ["bullmq", "ioredis", "@prisma/client"],
};
export default nextConfig;
