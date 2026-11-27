const TZ = "America/Los_Angeles";

function pacificParts(date: Date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(date);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour"), min: get("minute") };
}

/** Next midnight in Pacific Time: when YouTube API daily quotas reset. */
export function nextPacificMidnight(now = new Date()): Date {
  const { y, m, d } = pacificParts(now);
  // Midnight Pacific of the next day is 07:00 UTC (PDT) or 08:00 UTC (PST).
  for (const utcHour of [7, 8]) {
    const candidate = new Date(Date.UTC(y, m - 1, d + 1, utcHour, 0, 0));
    const p = pacificParts(candidate);
    if (p.h === 0 && p.min === 0) return candidate;
  }
  return new Date(now.getTime() + 24 * 60 * 60 * 1000); // unreachable fallback
}

/** Start (UTC instant) of the current quota day: the last midnight in Pacific Time. */
export function lastPacificMidnight(now = new Date()): Date {
  const { y, m, d } = pacificParts(now);
  for (const utcHour of [7, 8]) {
    const candidate = new Date(Date.UTC(y, m - 1, d, utcHour, 0, 0));
    const p = pacificParts(candidate);
    if (p.h === 0 && p.min === 0 && candidate.getTime() <= now.getTime()) return candidate;
  }
  return new Date(now.getTime() - 24 * 60 * 60 * 1000);
}
