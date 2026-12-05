import { prisma } from "@fanout/core";

/** Warn when a login with an end date is this close to it. The app cannot renew it: reconnecting is the fix. */
const WARN_DAYS = 10;

export interface TokenWarning {
  accountId: string;
  platform: string;
  name: string;
  message: string;
}

/** Accounts whose login was rejected, expired or is about to. Shown on the home screen. */
export async function tokenWarnings(now = new Date()): Promise<TokenWarning[]> {
  const accounts = await prisma.platformAccount.findMany({
    where: { OR: [{ platform: "INSTAGRAM" }, { platform: "THREADS" }, { platform: "FACEBOOK" }, { authError: { not: null } }] },
    select: { id: true, platform: true, displayName: true, expiresAt: true, authError: true },
  });
  const warnings: TokenWarning[] = [];
  for (const a of accounts) {
    const warn = (message: string) => warnings.push({ accountId: a.id, platform: a.platform, name: a.displayName, message });
    if (a.platform === "INSTAGRAM" || a.platform === "FACEBOOK") {
      // expiresAt is null when the login does not expire (the usual setup).
      const daysLeft = a.expiresAt ? Math.floor((a.expiresAt.getTime() - now.getTime()) / 86_400_000) : null;
      if (daysLeft !== null && daysLeft < 0) {
        warn("The login expired. Reconnect the account to publish again.");
      } else if (a.authError) {
        warn(`${a.authError} Reconnect the account to publish again.`);
      } else if (daysLeft !== null && daysLeft < WARN_DAYS) {
        warn(`The login expires in ${daysLeft} day(s) and is not renewed automatically. Reconnect the account before then.`);
      }
    } else if (a.platform === "THREADS") {
      const daysLeft = a.expiresAt ? Math.floor((a.expiresAt.getTime() - now.getTime()) / 86_400_000) : null;
      if (daysLeft !== null && daysLeft < 0) {
        warn("The login expired. Reconnect the account to publish again.");
      } else if (a.authError) {
        warn(`${a.authError} Reconnect the account to publish again.`);
      } else if (daysLeft !== null && daysLeft < WARN_DAYS) {
        warn(`The login expires in ${daysLeft} day(s). Publish a post or reconnect before it expires so Fanout can renew it.`);
      }
    } else if (a.authError) {
      warn(`${a.authError} Reconnect the account to publish again.`);
    }
  }
  return warnings;
}
