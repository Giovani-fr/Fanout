import { prisma } from "@fanout/core";
import type { TokenRefreshStore } from "./token-refresh";

export const prismaTokenRefreshStore: TokenRefreshStore = {
  async listInstagram() {
    return prisma.platformAccount.findMany({
      where: { platform: "INSTAGRAM" },
      select: { id: true, accessTokenEnc: true, expiresAt: true, tokenRefreshedAt: true },
    });
  },

  async saveRefreshed(id, data) {
    await prisma.platformAccount.update({
      where: { id },
      data: {
        accessTokenEnc: data.accessTokenEnc,
        expiresAt: data.expiresAt,
        tokenRefreshedAt: data.at,
        refreshError: null,
        refreshErrorAt: null,
      },
    });
  },

  async saveError(id, message, at) {
    await prisma.platformAccount.update({ where: { id }, data: { refreshError: message, refreshErrorAt: at } });
  },
};
