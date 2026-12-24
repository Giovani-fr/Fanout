import { FanoutLogo } from "../app-header";

export const metadata = {
  title: "Terms of Service — Fanout",
};

export default function TermsPage() {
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
            <a href="/terms" className="nav-link nav-link-active" aria-current="page">
              Terms
            </a>
            <a href="/privacy" className="nav-link">
              Privacy
            </a>
          </nav>
        </div>
      </header>

      <main className="page-container page-container-narrow stack-lg">
        <div className="page-head">
          <div>
            <h1>Terms of Service</h1>
            <p className="page-subtitle">Last updated: December 2026</p>
          </div>
          <a href="/privacy" className="btn btn-secondary btn-sm">
            Privacy Policy
          </a>
        </div>

        <article className="card legal-prose">
          <section className="legal-section">
            <h2>1. About Fanout</h2>
            <p>
              Fanout is a self-hosted multi-platform video publishing tool operated directly by the owner of this instance.
              It enables the instance operator to upload videos once, prepare platform-specific captions and settings, and
              publish those videos to their own connected social media accounts (including YouTube, Instagram, TikTok,
              Threads, and Facebook Pages).
            </p>
          </section>

          <section className="legal-section">
            <h2>2. Operator Responsibility and Content Ownership</h2>
            <p>
              Each Fanout deployment is independently hosted and controlled by its operator. You are solely responsible for
              all videos, titles, captions, hashtags, disclosures, and metadata submitted through this instance, as well as
              for ensuring that you hold all necessary rights, permissions, and music clearances before publishing.
            </p>
          </section>

          <section className="legal-section">
            <h2>3. Third-Party Platform Compliance</h2>
            <p>
              Connecting an account authorizes this Fanout instance to call the official APIs of the selected platforms
              strictly in response to your explicit actions (such as publishing, scheduling, or querying creator publishing
              limits). By using Fanout with any connected platform, you agree to comply with that platform&apos;s respective
              terms of service, community guidelines, and API policies, including YouTube&apos;s Terms of Service, Meta&apos;s
              Platform Terms (Instagram, Threads, and Facebook), and TikTok&apos;s Terms of Service, Music Usage
              Confirmation, and Branded Content Policy.
            </p>
          </section>

          <section className="legal-section">
            <h2>4. Explicit Action and Access Revocation</h2>
            <p>
              Fanout only publishes content when explicitly initiated or scheduled by the authenticated operator. You may
              disconnect any platform account at any time from the Accounts page—which removes stored credentials and
              revokes tokens upstream where supported—or directly through the connected platform&apos;s account security
              settings.
            </p>
          </section>

          <section className="legal-section">
            <h2>5. No Warranty and Limitation of Liability</h2>
            <p>
              Fanout is self-hosted software provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo;, without commercial
              guarantees or warranties of any kind, whether express or implied. Neither the software authors nor the
              instance operator guarantees uninterrupted availability or ongoing compatibility with third-party platform
              APIs, and neither is liable for failed uploads, quota limits, rate limiting, or moderation actions taken by
              third-party platforms.
            </p>
          </section>

          <section className="legal-section">
            <h2>6. Updates to These Terms</h2>
            <p>
              These Terms of Service may be updated over time to reflect changes in the software or supported platform
              integrations. Continued use of this Fanout instance after an update constitutes acceptance of the revised
              terms.
            </p>
          </section>
        </article>

        <footer className="legal-footer">
          <a href="/">← Back to Fanout</a>
          <a href="/privacy">Read Privacy Policy →</a>
        </footer>
      </main>
    </>
  );
}
