/** Absolute URL based on APP_URL (the request host can be internal behind a reverse proxy). */
export function appUrl(path: string): URL {
  return new URL(path, process.env.APP_URL ?? "http://localhost:3000");
}
