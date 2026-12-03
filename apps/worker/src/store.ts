import { prisma, type Prisma } from "@fanout/core";
import type { PublishStore, TargetRecord } from "./publish";

/** A target stuck in UPLOADING longer than this is considered abandoned (worker crashed). */
const STALE_MS = 15 * 60 * 1000;

export const prismaStore: PublishStore = {
  async load(id) {
    const t = await prisma.postTarget.findUnique({ where: { id }, include: { post: true, account: true } });
    if (!t) return null;
    const record: TargetRecord = {
      id: t.id,
      postId: t.postId,
      platform: t.platform,
      status: t.status,
      attempts: t.attempts,
      fields: t.fields as TargetRecord["fields"],
      videoPath: t.post.videoDeletedAt ? null : t.post.videoPath,
      videoMime: t.post.videoMime,
      remoteRef: t.remoteRef,
      account: t.account && {
        id: t.account.id,
        externalId: t.account.externalId,
        accessTokenEnc: t.account.accessTokenEnc,
        refreshTokenEnc: t.account.refreshTokenEnc,
        expiresAt: t.account.expiresAt,
        scopes: t.account.scopes,
      },
    };
    return record;
  },

  async claim(id) {
    const staleBefore = new Date(Date.now() - STALE_MS);
    const res = await prisma.postTarget.updateMany({
      where: {
        id,
        OR: [{ status: { in: ["PENDING", "ERROR"] } }, { status: "UPLOADING", updatedAt: { lt: staleBefore } }],
      },
      data: { status: "UPLOADING", progress: 0, errorCode: null, errorMessage: null, attempts: { increment: 1 } },
    });
    return res.count === 1;
  },

  async progress(id, percent) {
    await prisma.postTarget.update({ where: { id }, data: { progress: percent } });
  },

  async saveRemoteRef(id, ref) {
    await prisma.postTarget.update({ where: { id }, data: { remoteRef: ref } });
  },

  async saveTokens(accountId, t) {
    await prisma.platformAccount.update({
      where: { id: accountId },
      data: { ...t, authError: null, authErrorAt: null },
    });
  },

  async saveAuthError(accountId, message, at) {
    await prisma.platformAccount.update({ where: { id: accountId }, data: { authError: message, authErrorAt: at } });
  },

  async clearAuthError(accountId) {
    await prisma.platformAccount.updateMany({
      where: { id: accountId, authError: { not: null } },
      data: { authError: null, authErrorAt: null },
    });
  },

  async markPublished(id, r) {
    await prisma.postTarget.update({
      where: { id },
      data: { status: "PUBLISHED", progress: 100, externalId: r.externalId, url: r.url, publishedAt: new Date(), errorCode: null, errorMessage: null },
    });
  },

  async markError(id, code, message) {
    await prisma.postTarget.update({ where: { id }, data: { status: "ERROR", errorCode: code, errorMessage: message } });
  },

  async markRetrying(id, code, message) {
    const data: Prisma.PostTargetUpdateInput = { status: "PENDING", errorCode: code, errorMessage: `${message} (will retry)` };
    await prisma.postTarget.update({ where: { id }, data });
  },
};
