import { prisma } from "@fanout/core";
import { DisconnectButton } from "./disconnect-button";

export const dynamic = "force-dynamic";

export default async function AccountsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; connected?: string }>;
}) {
  const { error, connected } = await searchParams;
  const accounts = await prisma.platformAccount.findMany({ orderBy: { createdAt: "asc" } });
  const youtube = accounts.filter((a) => a.platform === "YOUTUBE");
  const instagram = accounts.filter((a) => a.platform === "INSTAGRAM");
  const tiktok = accounts.filter((a) => a.platform === "TIKTOK");
  const threads = accounts.filter((a) => a.platform === "THREADS");
  const facebook = accounts.filter((a) => a.platform === "FACEBOOK");

  return (
    <main style={{ padding: 32, maxWidth: 640 }}>
      <p>
        <a href="/">← Home</a>
      </p>
      <h1>Connected accounts</h1>

      {error && (
        <p role="alert" style={{ color: "crimson" }}>
          {error}
        </p>
      )}
      {connected && <p style={{ color: "green" }}>Connected: {connected}</p>}

      <h2>YouTube</h2>
      {youtube.length === 0 && <p>No channel connected.</p>}
      <ul>
        {youtube.map((a) => (
          <li key={a.id}>
            ● {a.displayName} <DisconnectButton id={a.id} />
          </li>
        ))}
      </ul>
      <p>
        <a href="/api/oauth/youtube/start">{youtube.length ? "Connect another channel" : "Connect YouTube"}</a>
      </p>

      <h2>Instagram</h2>
      {instagram.length === 0 && <p>No account connected.</p>}
      <ul>
        {instagram.map((a) => (
          <li key={a.id}>
            ● @{a.displayName} <DisconnectButton id={a.id} />
            <div style={{ fontSize: 13, opacity: 0.75 }}>
              {a.expiresAt ? `Login valid until ${a.expiresAt.toISOString().slice(0, 10)}. It is not renewed automatically.` : "Login does not expire."}
            </div>
            {a.authError && (
              <div role="alert" style={{ fontSize: 13, color: "crimson" }}>
                {a.authError} Reconnect the account to publish again.
              </div>
            )}
          </li>
        ))}
      </ul>
      <p>
        <a href="/api/oauth/instagram/start">{instagram.length ? "Connect another account" : "Connect Instagram"}</a>
      </p>
      <p style={{ fontSize: 13, opacity: 0.75 }}>Requires an Instagram professional (business or creator) account, shared with this app through its business portfolio. One login can connect several accounts.</p>
      <h2>TikTok</h2>
      {tiktok.length === 0 && <p>No account connected.</p>}
      <ul>
        {tiktok.map((a) => (
          <li key={a.id}>
            ● {a.displayName} <DisconnectButton id={a.id} />
            {a.authError && (
              <div role="alert" style={{ fontSize: 13, color: "crimson" }}>
                {a.authError} Reconnect the account to publish again.
              </div>
            )}
          </li>
        ))}
      </ul>
      <p>
        <a href="/api/oauth/tiktok/start">{tiktok.length ? "Connect another account" : "Connect TikTok"}</a>
      </p>
      <p style={{ fontSize: 13, opacity: 0.75 }}>Uses Login Kit v2 and Content Posting API v2. Unaudited apps are limited to private test posts until TikTok audit approval.</p>

      <h2>Threads</h2>
      {threads.length === 0 && <p>No account connected.</p>}
      <ul>
        {threads.map((a) => (
          <li key={a.id}>
            ● @{a.displayName} <DisconnectButton id={a.id} />
            <div style={{ fontSize: 13, opacity: 0.75 }}>
              {a.expiresAt
                ? `Login valid until ${a.expiresAt.toISOString().slice(0, 10)}. Renewed automatically when publishing within 7 days of expiry.`
                : "Long-lived token."}
            </div>
            {a.authError && (
              <div role="alert" style={{ fontSize: 13, color: "crimson" }}>
                {a.authError} Reconnect the account to publish again.
              </div>
            )}
          </li>
        ))}
      </ul>
      <p>
        <a href="/api/oauth/threads/start">{threads.length ? "Connect another account" : "Connect Threads"}</a>
      </p>
      <p style={{ fontSize: 13, opacity: 0.75 }}>Uses the Threads API (graph.threads.net) with 60-day long-lived tokens. Video publishing requires MEDIA_PUBLIC_URL.</p>

      <h2>Facebook Page</h2>
      {facebook.length === 0 && <p>No Page connected.</p>}
      <ul>
        {facebook.map((a) => (
          <li key={a.id}>
            ● {a.displayName} <DisconnectButton id={a.id} />
            <div style={{ fontSize: 13, opacity: 0.75 }}>
              {a.expiresAt ? `Login valid until ${a.expiresAt.toISOString().slice(0, 10)}. It is not renewed automatically.` : "Login does not expire."}
            </div>
            {a.authError && (
              <div role="alert" style={{ fontSize: 13, color: "crimson" }}>
                {a.authError} Reconnect the Page to publish again.
              </div>
            )}
          </li>
        ))}
      </ul>
      <p>
        <a href="/api/oauth/facebook/start">{facebook.length ? "Connect another Page" : "Connect Facebook Page"}</a>
      </p>
      <p style={{ fontSize: 13, opacity: 0.75 }}>Connects one or more Facebook Pages with Page Access Tokens. Supports Reels (3s to 90s) and Page Videos (&gt; 90s via MEDIA_PUBLIC_URL).</p>
    </main>
  );
}
