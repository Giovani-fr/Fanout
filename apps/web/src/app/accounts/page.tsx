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
      <p>Coming soon.</p>
      <h2>TikTok</h2>
      <p>Coming soon.</p>
    </main>
  );
}
