import { isAuthenticated } from "@/lib/auth";
import { loadRecentPosts } from "@/lib/post-view";
import { youtubeQuotaStatus } from "@/lib/quota-status";
import { tokenWarnings } from "@/lib/token-warnings";
import { AppHeader } from "./app-header";
import { LandingPage } from "./landing-page";
import { PLATFORM_LABEL, StatusBadge } from "./status-badge";

export const dynamic = "force-dynamic";

export default async function Home() {
  if (!(await isAuthenticated())) {
    return <LandingPage />;
  }

  const [posts, quota, warnings] = await Promise.all([loadRecentPosts(), youtubeQuotaStatus(), tokenWarnings()]);
  const quotaPct = quota.limit > 0 ? Math.min(100, Math.round((quota.used / quota.limit) * 100)) : 0;

  return (
    <>
      <AppHeader />
      <main className="page-container stack-lg">
        <div className="page-head">
          <div>
            <h1>Dashboard</h1>
            <p className="page-subtitle">Publish once and track delivery across all connected platforms.</p>
          </div>
          <a href="/posts/new" className="btn btn-primary">
            + New post
          </a>
        </div>

        {warnings.length > 0 && (
          <div className="stack-sm">
            {warnings.map((w) => {
              const label = PLATFORM_LABEL[w.platform as keyof typeof PLATFORM_LABEL] ?? w.platform;
              const name = w.platform === "INSTAGRAM" || w.platform === "THREADS" ? `@${w.name}` : w.name;
              return (
                <div key={w.accountId} role="alert" className="alert alert-error">
                  <span>
                    <strong>
                      {label} {name}:
                    </strong>{" "}
                    {w.message}
                  </span>
                  <a href="/accounts" className="btn btn-secondary btn-sm">
                    Open accounts
                  </a>
                </div>
              );
            })}
          </div>
        )}

        <section className="quota-card" aria-label="YouTube daily quota">
          <div className="quota-header">
            <span className="quota-title">YouTube uploads today (estimate)</span>
            <span className="quota-metric">
              {quota.used} of {quota.limit}
            </span>
          </div>
          <div className="quota-track" role="progressbar" aria-valuenow={quota.used} aria-valuemin={0} aria-valuemax={quota.limit}>
            <div className={`quota-fill${quotaPct >= 80 ? " quota-fill-high" : ""}`} style={{ width: `${quotaPct}%` }} />
          </div>
          <span className="quota-reset">Resets {new Date(quota.resetsAt).toLocaleString()}.</span>
        </section>

        <section className="stack-md">
          <div className="section-heading">
            <h2>Recent posts</h2>
          </div>

          {posts.length === 0 ? (
            <div className="empty-state">
              <h2>No posts yet</h2>
              <p>Upload a video, tailor captions per platform, and publish or schedule from one place.</p>
              <a href="/posts/new" className="btn btn-primary">
                + New post
              </a>
            </div>
          ) : (
            <ul className="post-list">
              {posts.map((p) => (
                <li key={p.id}>
                  <a href={`/posts/${p.id}`} className="post-card">
                    <div className="post-card-top">
                      <span className="post-card-title">{p.title}</span>
                      <span className="post-card-date">{new Date(p.createdAt).toLocaleString()}</span>
                    </div>
                    <div className="badge-row">
                      {p.targets.map((t) => (
                        <StatusBadge key={t.id} target={t} scheduledAt={p.scheduledAt} />
                      ))}
                    </div>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </>
  );
}
