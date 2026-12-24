import { prisma } from "@fanout/core";
import { AppHeader } from "../app-header";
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
    <>
      <AppHeader />
      <main className="page-container stack-lg">
        <div className="page-head">
          <div>
            <h1>Connected accounts</h1>
            <p className="page-subtitle">Manage OAuth connections and monitor token status across platforms.</p>
          </div>
        </div>

        {error && (
          <p role="alert" className="alert alert-error">
            {error}
          </p>
        )}
        {connected && (
          <p className="alert alert-success">
            <span>
              <strong>Connected:</strong> {connected}
            </span>
          </p>
        )}

        <div className="accounts-grid">
          <section className="account-card">
            <div className="stack-md">
              <div className="account-card-head">
                <h2>YouTube</h2>
                <span className={`badge ${youtube.length ? "badge-published" : "badge-neutral"}`}>
                  <span className="badge-dot" aria-hidden="true" />
                  {youtube.length ? `${youtube.length} connected` : "Disconnected"}
                </span>
              </div>

              {youtube.length === 0 ? (
                <p className="account-empty">No channel connected.</p>
              ) : (
                <ul className="account-list">
                  {youtube.map((a) => (
                    <li key={a.id} className="account-item">
                      <div className="account-item-top">
                        <span className="account-name">
                          <span className={`status-dot ${a.authError ? "status-dot-error" : "status-dot-ok"}`} aria-hidden="true" />
                          {a.displayName}
                        </span>
                        <DisconnectButton id={a.id} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="account-card-footer">
              <a href="/api/oauth/youtube/start" className={`btn ${youtube.length ? "btn-secondary" : "btn-primary"} btn-full`}>
                {youtube.length ? "Connect another channel" : "Connect YouTube"}
              </a>
            </div>
          </section>

          <section className="account-card">
            <div className="stack-md">
              <div className="account-card-head">
                <h2>Instagram</h2>
                <span className={`badge ${instagram.length ? "badge-published" : "badge-neutral"}`}>
                  <span className="badge-dot" aria-hidden="true" />
                  {instagram.length ? `${instagram.length} connected` : "Disconnected"}
                </span>
              </div>

              {instagram.length === 0 ? (
                <p className="account-empty">No account connected.</p>
              ) : (
                <ul className="account-list">
                  {instagram.map((a) => (
                    <li key={a.id} className="account-item">
                      <div className="account-item-top">
                        <span className="account-name">
                          <span className={`status-dot ${a.authError ? "status-dot-error" : "status-dot-ok"}`} aria-hidden="true" />
                          @{a.displayName}
                        </span>
                        <DisconnectButton id={a.id} />
                      </div>
                      <div className="account-meta">
                        {a.expiresAt
                          ? `Login valid until ${a.expiresAt.toISOString().slice(0, 10)}. It is not renewed automatically.`
                          : "Login does not expire."}
                      </div>
                      {a.authError && (
                        <div role="alert" className="account-error">
                          {a.authError} Reconnect the account to publish again.
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              <p className="account-note">
                Requires an Instagram professional (business or creator) account, shared with this app through its business portfolio. One
                login can connect several accounts.
              </p>
            </div>

            <div className="account-card-footer">
              <a href="/api/oauth/instagram/start" className={`btn ${instagram.length ? "btn-secondary" : "btn-primary"} btn-full`}>
                {instagram.length ? "Connect another account" : "Connect Instagram"}
              </a>
            </div>
          </section>

          <section className="account-card">
            <div className="stack-md">
              <div className="account-card-head">
                <h2>TikTok</h2>
                <span className={`badge ${tiktok.length ? "badge-published" : "badge-neutral"}`}>
                  <span className="badge-dot" aria-hidden="true" />
                  {tiktok.length ? `${tiktok.length} connected` : "Disconnected"}
                </span>
              </div>

              {tiktok.length === 0 ? (
                <p className="account-empty">No account connected.</p>
              ) : (
                <ul className="account-list">
                  {tiktok.map((a) => (
                    <li key={a.id} className="account-item">
                      <div className="account-item-top">
                        <span className="account-name">
                          <span className={`status-dot ${a.authError ? "status-dot-error" : "status-dot-ok"}`} aria-hidden="true" />
                          {a.displayName}
                        </span>
                        <DisconnectButton id={a.id} />
                      </div>
                      {a.authError && (
                        <div role="alert" className="account-error">
                          {a.authError} Reconnect the account to publish again.
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              <p className="account-note">
                Uses Login Kit v2 and Content Posting API v2. Unaudited apps are limited to private test posts until TikTok audit approval.
              </p>
            </div>

            <div className="account-card-footer">
              <a href="/api/oauth/tiktok/start" className={`btn ${tiktok.length ? "btn-secondary" : "btn-primary"} btn-full`}>
                {tiktok.length ? "Connect another account" : "Connect TikTok"}
              </a>
            </div>
          </section>

          <section className="account-card">
            <div className="stack-md">
              <div className="account-card-head">
                <h2>Threads</h2>
                <span className={`badge ${threads.length ? "badge-published" : "badge-neutral"}`}>
                  <span className="badge-dot" aria-hidden="true" />
                  {threads.length ? `${threads.length} connected` : "Disconnected"}
                </span>
              </div>

              {threads.length === 0 ? (
                <p className="account-empty">No account connected.</p>
              ) : (
                <ul className="account-list">
                  {threads.map((a) => (
                    <li key={a.id} className="account-item">
                      <div className="account-item-top">
                        <span className="account-name">
                          <span className={`status-dot ${a.authError ? "status-dot-error" : "status-dot-ok"}`} aria-hidden="true" />
                          @{a.displayName}
                        </span>
                        <DisconnectButton id={a.id} />
                      </div>
                      <div className="account-meta">
                        {a.expiresAt
                          ? `Login valid until ${a.expiresAt.toISOString().slice(0, 10)}. Renewed automatically when publishing within 7 days of expiry.`
                          : "Long-lived token."}
                      </div>
                      {a.authError && (
                        <div role="alert" className="account-error">
                          {a.authError} Reconnect the account to publish again.
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              <p className="account-note">
                Uses the Threads API (graph.threads.net) with 60-day long-lived tokens. Video publishing requires <code>MEDIA_PUBLIC_URL</code>.
              </p>
            </div>

            <div className="account-card-footer">
              <a href="/api/oauth/threads/start" className={`btn ${threads.length ? "btn-secondary" : "btn-primary"} btn-full`}>
                {threads.length ? "Connect another account" : "Connect Threads"}
              </a>
            </div>
          </section>

          <section className="account-card">
            <div className="stack-md">
              <div className="account-card-head">
                <h2>Facebook Page</h2>
                <span className={`badge ${facebook.length ? "badge-published" : "badge-neutral"}`}>
                  <span className="badge-dot" aria-hidden="true" />
                  {facebook.length ? `${facebook.length} connected` : "Disconnected"}
                </span>
              </div>

              {facebook.length === 0 ? (
                <p className="account-empty">No Page connected.</p>
              ) : (
                <ul className="account-list">
                  {facebook.map((a) => (
                    <li key={a.id} className="account-item">
                      <div className="account-item-top">
                        <span className="account-name">
                          <span className={`status-dot ${a.authError ? "status-dot-error" : "status-dot-ok"}`} aria-hidden="true" />
                          {a.displayName}
                        </span>
                        <DisconnectButton id={a.id} />
                      </div>
                      <div className="account-meta">
                        {a.expiresAt
                          ? `Login valid until ${a.expiresAt.toISOString().slice(0, 10)}. It is not renewed automatically.`
                          : "Login does not expire."}
                      </div>
                      {a.authError && (
                        <div role="alert" className="account-error">
                          {a.authError} Reconnect the Page to publish again.
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              <p className="account-note">
                Connects one or more Facebook Pages with Page Access Tokens. Supports Reels (3s to 90s) and Page Videos (&gt; 90s via{" "}
                <code>MEDIA_PUBLIC_URL</code>).
              </p>
            </div>

            <div className="account-card-footer">
              <a href="/api/oauth/facebook/start" className={`btn ${facebook.length ? "btn-secondary" : "btn-primary"} btn-full`}>
                {facebook.length ? "Connect another Page" : "Connect Facebook Page"}
              </a>
            </div>
          </section>
        </div>
      </main>
    </>
  );
}
