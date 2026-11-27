-- AlterTable
ALTER TABLE "PlatformAccount" ADD COLUMN     "refreshError" TEXT,
ADD COLUMN     "refreshErrorAt" TIMESTAMP(3),
ADD COLUMN     "tokenRefreshedAt" TIMESTAMP(3);
