import { prisma } from "@fanout/core";

/** Warn when a login is this close to expiring (the worker renews it long before that). */
const WARN_DAYS = 10;

export interface TokenWarning {
  accountId: string;
  platform: string;
  name: string;
  message: string;
}

/** Accounts whose login could not be renewed, or is about to expire. Shown on the home screen. */
export async function tokenWarnings(now = new Date()): Promise<TokenWarning[]> {
  const accounts = await prisma.platformAccount.findMany({
    where: { platform: "INSTAGRAM" },
    select: { id: true, platform: true, displayName: true, expiresAt: true, refreshError: true },
  });
  const warnings: TokenWarning[] = [];
  for (const a of accounts) {
    const daysLeft = a.expiresAt ? Math.floor((a.expiresAt.getTime() - now.getTime()) / 86_400_000) : null;
    if (daysLeft !== null && daysLeft < 0) {
      warnings.push({ accountId: a.id, platform: a.platform, name: a.displayName, message: "The login expired. Reconnect the account to publish again." });
    } else if (a.refreshError) {
      const tail = daysLeft !== null && daysLeft < WARN_DAYS ? ` The current login expires in ${daysLeft} day(s).` : "";
      warnings.push({ accountId: a.id, platform: a.platform, name: a.displayName, message: `Could not renew the login: ${a.refreshError}${tail}` });
    } else if (daysLeft !== null && daysLeft < WARN_DAYS) {
      warnings.push({ accountId: a.id, platform: a.platform, name: a.displayName, message: `The login expires in ${daysLeft} day(s) and has not been renewed yet.` });
    }
  }
  return warnings;
}
