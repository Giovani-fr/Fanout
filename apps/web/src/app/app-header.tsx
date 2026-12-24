"use client";

import { usePathname } from "next/navigation";
import { LogoutButton } from "./logout-button";

export function FanoutLogo({ size = 28 }: { size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      className="brand-icon"
    >
      <defs>
        <linearGradient id="fanout-brand-grad" x1="26" y1="12" x2="56" y2="52" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="100%" stopColor="#6366f1" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="14" fill="#0f172a" />
      <rect x="1" y="1" width="62" height="62" rx="13" stroke="#94a3b8" strokeOpacity="0.22" strokeWidth="2" />
      <path
        d="M13 21.5C13 19.6 15.1 18.4 16.7 19.4L30.8 29.9C32.2 30.9 32.2 33.1 30.8 34.1L16.7 44.6C15.1 45.6 13 44.4 13 42.5V21.5Z"
        fill="#f8fafc"
      />
      <g stroke="url(#fanout-brand-grad)" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M31 28.5L48.5 16.5" />
        <path d="M41.5 15.5L49 16L46.5 23" />
        <path d="M33 32H52" />
        <path d="M46.5 26.8L52.5 32L46.5 37.2" />
        <path d="M31 35.5L48.5 47.5" />
        <path d="M46.5 41L49 48L41.5 48.5" />
      </g>
    </svg>
  );
}

export function AppHeader() {
  const pathname = usePathname();
  const isHome = pathname === "/";
  const isAccounts = pathname === "/accounts";
  const isNewPost = pathname === "/posts/new";

  return (
    <header className="app-header">
      <div className="app-header-inner">
        <a href="/" className="brand-link">
          <FanoutLogo size={28} />
          <span>Fanout</span>
        </a>

        <nav className="header-nav" aria-label="Primary">
          <a href="/" className={`nav-link${isHome ? " nav-link-active" : ""}`} aria-current={isHome ? "page" : undefined}>
            Home
          </a>
          <a
            href="/accounts"
            className={`nav-link${isAccounts ? " nav-link-active" : ""}`}
            aria-current={isAccounts ? "page" : undefined}
          >
            Accounts
          </a>
          <a
            href="/posts/new"
            className="btn btn-primary btn-sm"
            aria-current={isNewPost ? "page" : undefined}
          >
            + New post
          </a>
          <LogoutButton />
        </nav>
      </div>
    </header>
  );
}
