import { FanoutLogo } from "../app-header";

export const metadata = {
  title: "Privacy Policy — Fanout",
};

export default function PrivacyPage() {
  return (
    <>
      <header className="app-header">
        <div className="app-header-inner">
          <a href="/" className="brand-link">
            <FanoutLogo size={28} />
            <span>Fanout</span>
          </a>
          <nav className="header-nav" aria-label="Legal navigation">
            <a href="/" className="nav-link">
              Home
            </a>
            <a href="/terms" className="nav-link">
              Terms
            </a>
            <a href="/privacy" className="nav-link nav-link-active" aria-current="page">
              Privacy
            </a>
          </nav>
        </div>
      </header>

      <main className="page-container page-container-narrow stack-lg">
        <div className="page-head">
          <div>
            <h1>Privacy Policy</h1>
            <p className="page-subtitle">Last updated: December 2026</p>
          </div>
          <a href="/terms" className="btn btn-secondary btn-sm">
            Terms of Service
          </a>
        </div>

        <article className="card legal-prose">
          <section className="legal-section">
            <h2>1. Self-Hosted Architecture</h2>
            <p>
              Fanout is a self-hosted application deployed and controlled exclusively by the operator of this instance. All
              application data, database records, and uploaded media remain on the operator&apos;s own infrastructure.
              Fanout does not include third-party analytics, advertising trackers, or telemetry.
            </p>
          </section>

          <section className="legal-section">
            <h2>2. Information Collected</h2>
            <p>Fanout processes only the minimum data needed to authenticate your accounts and publish your videos:</p>
            <ul className="legal-list">
              <li>
                <strong>Connected account data:</strong> OAuth access tokens, refresh tokens, token expiration timestamps,
                and basic platform account identifiers (such as channel name, username, display name, or creator publishing
                capabilities returned by the platform).
              </li>
              <li>
                <strong>Post and media data:</strong> Video files uploaded by the operator together with titles,
                descriptions, captions, hashtags, platform-specific publishing options, schedule timestamps, and resulting
                publication links or error messages.
              </li>
            </ul>
          </section>

          <section className="legal-section">
            <h2>3. Storage, Encryption, and Sharing</h2>
            <p>
              All OAuth tokens are encrypted at rest in the instance database using <strong>AES-256-GCM</strong> with an
              operator-managed secret key. Web sessions use signed, HTTP-only cookies.
            </p>
            <p>
              Fanout never sells, rents, or shares your data with third parties. Media files and post metadata are
              transmitted exclusively to the official APIs of the social platforms you explicitly select when creating a
              post. If optional AI caption adaptation is enabled by the operator, only the text fields (never video files
              or OAuth tokens) are sent to the configured AI provider upon request.
            </p>
          </section>

          <section className="legal-section">
            <h2>4. Video Retention and Automatic Cleanup</h2>
            <p>
              Each post follows an operator-configured cleanup policy controlling how long the uploaded video file stays on
              the server after publishing:
            </p>
            <ul className="legal-list">
              <li>
                <strong>Right away (now):</strong> deletes the local video file immediately after all selected target
                platforms finish publishing.
              </li>
              <li>
                <strong>After N days:</strong> automatically deletes the local video file once the configured retention
                window elapses.
              </li>
              <li>
                <strong>Never:</strong> retains the video file on the operator&apos;s server until the post is manually
                deleted.
              </li>
            </ul>
            <p>Abandoned partial uploads are also cleaned up automatically on a periodic sweep.</p>
          </section>

          <section className="legal-section">
            <h2>5. Access Revocation and Data Deletion</h2>
            <p>You retain full control over your connected accounts and stored content:</p>
            <ul className="legal-list">
              <li>
                <strong>Disconnect an account:</strong> click <strong>Disconnect</strong> on the Accounts page to delete
                the stored account record and encrypted OAuth tokens immediately (and trigger upstream OAuth revocation
                where supported by the platform).
              </li>
              <li>
                <strong>Delete a post:</strong> click <strong>Delete post</strong> on any post status page to remove the
                post record from Fanout and immediately delete the local video file if it still exists on disk.
              </li>
              <li>
                <strong>Platform security settings:</strong> you can also revoke Fanout&apos;s access at any time directly
                inside each connected platform&apos;s security or connected-apps settings.
              </li>
            </ul>
          </section>
        </article>

        <footer className="legal-footer">
          <a href="/">← Back to Fanout</a>
          <a href="/terms">Read Terms of Service →</a>
        </footer>
      </main>
    </>
  );
}
