"use client";

import { useState, type FormEvent } from "react";
import { FanoutLogo } from "../app-header";

export default function LoginPage() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const password = new FormData(e.currentTarget).get("password");
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ password }),
    });
    if (res.ok) {
      window.location.href = "/";
      return;
    }
    setError((await res.json().catch(() => ({}))).error ?? "Login failed.");
    setBusy(false);
  }

  return (
    <main className="login-shell">
      <section className="login-card">
        <div className="login-brand">
          <FanoutLogo size={48} />
          <div>
            <h1>Fanout</h1>
            <p>Multi-platform video publishing</p>
          </div>
        </div>

        <form method="post" onSubmit={onSubmit} className="stack-md">
          <input
            type="text"
            name="username"
            autoComplete="username"
            defaultValue="fanout"
            readOnly
            tabIndex={-1}
            aria-hidden="true"
            className="sr-only"
          />

          <div className="field">
            <label htmlFor="password" className="field-label">
              Password
            </label>
            <div className="password-row">
              <input
                id="password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                required
                autoFocus
                className="input"
                placeholder="Enter your password"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                aria-pressed={showPassword}
                className="btn btn-secondary"
              >
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
          </div>

          <button type="submit" disabled={busy} className="btn btn-primary btn-full">
            {busy ? "Signing in..." : "Sign in"}
          </button>

          {error && (
            <p role="alert" className="alert alert-error">
              {error}
            </p>
          )}
        </form>

        <footer className="login-footer">
          <a href="/terms">Terms of Service</a>
          <span aria-hidden="true">·</span>
          <a href="/privacy">Privacy Policy</a>
        </footer>
      </section>
    </main>
  );
}
