-- The Unified Login token is not renewed by the app: the worker only checks that it still works.
ALTER TABLE "PlatformAccount" DROP COLUMN "tokenRefreshedAt";
ALTER TABLE "PlatformAccount" RENAME COLUMN "refreshError" TO "authError";
ALTER TABLE "PlatformAccount" RENAME COLUMN "refreshErrorAt" TO "authErrorAt";
