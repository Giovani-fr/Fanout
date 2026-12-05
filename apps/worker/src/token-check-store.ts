import { prisma } from "@fanout/core";
import type { TokenCheckStore } from "./token-check";

export function prismaTokenCheckStoreFor(platform: "INSTAGRAM" | "FACEBOOK"): TokenCheckStore {
  return {
    async listInstagram() {
      return prisma.platformAccount.findMany({
        where: { platform },
        select: { id: true, accessTokenEnc: true, expiresAt: true },
      });
    },

    async saveOk(id) {
      await prisma.platformAccount.updateMany({
        where: { id, authError: { not: null } },
        data: { authError: null, authErrorAt: null },
      });
    },

    async saveError(id, message, at) {
      await prisma.platformAccount.update({ where: { id }, data: { authError: message, authErrorAt: at } });
    },
  };
}

export const prismaTokenCheckStore: TokenCheckStore = prismaTokenCheckStoreFor("INSTAGRAM");
