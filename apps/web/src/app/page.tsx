import { loadRecentPosts } from "@/lib/post-view";
import { youtubeQuotaStatus } from "@/lib/quota-status";
import { tokenWarnings } from "@/lib/token-warnings";
import { LogoutButton } from "./logout-button";
import { PLATFORM_LABEL, StatusBadge } from "./status-badge";

export const dynamic = "force-dynamic";

export default async function Home() {
  const [posts, quota, warnings] = await Promise.all([loadRecentPosts(), youtubeQuotaStatus(), tokenWarnings()]);
  return (
    <main style={{ padding: 32, maxWidth: 860 }}>
      <h1>Fanout</h1>
      <p>
        <a href="/posts/new">+ New post</a> · <a href="/accounts">Connected accounts</a> · <LogoutButton />
      </p>

      {warnings.map((w) => {
        const label = PLATFORM_LABEL[w.platform as keyof typeof PLATFORM_LABEL] ?? w.platform;
        const name = w.platform === "INSTAGRAM" || w.platform === "THREADS" ? `@${w.name}` : w.name;
        return (
          <p key={w.accountId} role="alert" style={{ color: "crimson" }}>
            {label} {name}: {w.message} <a href="/accounts">Open accounts</a>
          </p>
        );
      })}

      <p>
        <small>
          YouTube uploads today (estimate): {quota.used} of {quota.limit}. Resets {new Date(quota.resetsAt).toLocaleString()}.
        </small>
      </p>

      <h2>Recent posts</h2>
      {posts.length === 0 && <p>No posts yet.</p>}
      <ul style={{ listStyle: "none", padding: 0 }}>
        {posts.map((p) => (
          <li key={p.id} style={{ padding: "10px 0", borderTop: "1px solid #ddd" }}>
            <a href={`/posts/${p.id}`}>
              <strong>{p.title}</strong>
            </a>{" "}
            <small>{new Date(p.createdAt).toLocaleString()}</small>
            <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
              {p.targets.map((t) => (
                <StatusBadge key={t.id} target={t} scheduledAt={p.scheduledAt} />
              ))}
            </div>
          </li>
        ))}
      </ul>
    </main>
  );
}
