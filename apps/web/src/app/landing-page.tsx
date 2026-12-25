import { FanoutLogo } from "./app-header";

const SUPPORTED_PLATFORMS = ["YouTube", "Instagram Reels", "TikTok", "Threads", "Facebook Pages"] as const;

const WORKFLOW_STEPS = [
  {
    number: "1",
    title: "Connect accounts via official OAuth",
    description:
      "Authorize your own YouTube, Instagram, TikTok, Threads, and Facebook accounts through each platform's official OAuth 2.0 flow. Tokens are encrypted at rest with AES-256-GCM and can be revoked anytime.",
  },
  {
    number: "2",
    title: "Upload & customize copy per platform",
    description:
      "Upload your video once with resumable chunked transfers, then tailor titles, captions, hashtags, visibility, and platform-specific publishing controls before anything is submitted.",
  },
  {
    number: "3",
    title: "Publish now, schedule, or send to TikTok Inbox",
    description:
      "Publish immediately with live status tracking and automatic retries, schedule releases for a future date, or upload directly to your TikTok Inbox as a draft.",
  },
] as const;

const TIKTOK_CAPABILITIES = [
  {
    badge: "OAuth 2.0",
    title: "Login Kit",
    description:
      "Connects your TikTok creator account using TikTok's official OAuth 2.0 authorization flow (Login Kit) to display your creator profile and request explicit publishing permissions. Access can be disconnected at any time.",
  },
  {
    badge: "Direct Post",
    title: "Content Posting API — Direct Post",
    description:
      "Queries real-time creator_info before every upload to check account eligibility, max video duration, and available privacy levels. Creators explicitly choose visibility, toggle comments/duet/stitch interactions, set commercial content disclosures (Your brand / Branded content), and confirm TikTok's Music Usage Confirmation before publishing.",
  },
  {
    badge: "Draft Workflow",
    title: "Inbox (Draft) Mode",
    description:
      "Transfers the uploaded video directly to the creator's TikTok Inbox as a draft so final captions, sounds, effects, and posting can be completed inside the TikTok mobile app.",
  },
] as const;

export function LandingPage() {
  return (
    <div className="landing-shell">
      <header className="app-header">
        <div className="app-header-inner">
          <a href="/" className="brand-link">
            <FanoutLogo size={28} />
            <span>Fanout</span>
          </a>

          <nav className="header-nav" aria-label="Public navigation">
            <a href="/terms" className="nav-link">
              Terms
            </a>
            <a href="/privacy" className="nav-link">
              Privacy
            </a>
            <a href="/login" className="btn btn-primary btn-sm">
              Sign in
            </a>
          </nav>
        </div>
      </header>

      <main className="page-container landing-main">
        <section className="landing-hero" aria-labelledby="landing-hero-title">
          <div className="landing-eyebrow">
            <span className="landing-eyebrow-dot" aria-hidden="true" />
            <span>Self-hosted multi-platform video publishing studio</span>
          </div>

          <h1 id="landing-hero-title" className="landing-title">
            Fanout Studio
          </h1>

          <p className="landing-lead">
            Upload once, adapt captions for each audience, and publish across YouTube, Instagram, TikTok, Threads, and
            Facebook from a single private workspace under your own control.
          </p>

          <div className="landing-cta-row">
            <a href="/login" className="btn btn-primary">
              Sign in to Studio
            </a>
            <a href="#tiktok-integration" className="btn btn-secondary">
              TikTok integration details
            </a>
          </div>

          <ul className="landing-platform-list" aria-label="Supported platforms">
            {SUPPORTED_PLATFORMS.map((platform) => (
              <li key={platform} className="landing-platform-pill">
                {platform}
              </li>
            ))}
          </ul>
        </section>

        <section className="landing-section" aria-labelledby="how-it-works-title">
          <div className="landing-section-head">
            <h2 id="how-it-works-title" className="landing-section-title">
              How it works
            </h2>
            <p className="landing-section-subtitle">
              A focused three-step workflow designed for creators managing multiple video channels.
            </p>
          </div>

          <div className="landing-grid-3">
            {WORKFLOW_STEPS.map((step) => (
              <article key={step.number} className="card landing-feature-card">
                <div className="landing-card-top">
                  <span className="step-number" aria-hidden="true">
                    {step.number}
                  </span>
                  <h3>{step.title}</h3>
                </div>
                <p className="landing-card-body">{step.description}</p>
              </article>
            ))}
          </div>
        </section>

        <section id="tiktok-integration" className="landing-section" aria-labelledby="tiktok-integration-title">
          <div className="card landing-integration-panel">
            <div className="landing-section-head">
              <span className="badge badge-uploading">Official TikTok APIs</span>
              <h2 id="tiktok-integration-title" className="landing-section-title">
                TikTok integration
              </h2>
              <p className="landing-section-subtitle">
                Built on TikTok&apos;s official Login Kit and Content Posting API with transparent, creator-controlled
                publishing choices before any video is submitted.
              </p>
            </div>

            <div className="landing-grid-3">
              {TIKTOK_CAPABILITIES.map((item) => (
                <article key={item.title} className="card-elevated landing-subcard">
                  <span className="landing-subcard-tag">{item.badge}</span>
                  <h3>{item.title}</h3>
                  <p className="landing-card-body">{item.description}</p>
                </article>
              ))}
            </div>
          </div>
        </section>
      </main>

      <footer className="landing-footer">
        <div className="landing-footer-inner">
          <div className="landing-footer-brand">
            <FanoutLogo size={22} />
            <span>Fanout Studio — Self-hosted multi-platform video publishing.</span>
          </div>

          <nav className="landing-footer-links" aria-label="Footer">
            <a href="/terms">Terms of Service</a>
            <span aria-hidden="true">·</span>
            <a href="/privacy">Privacy Policy</a>
            <span aria-hidden="true">·</span>
            <a href="/login">Sign in</a>
          </nav>
        </div>
      </footer>
    </div>
  );
}
