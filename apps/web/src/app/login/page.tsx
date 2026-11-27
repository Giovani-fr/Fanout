"use client";

import { useState, type FormEvent } from "react";

export default function LoginPage() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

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
    <main style={{ maxWidth: 360, margin: "20vh auto", padding: 16 }}>
      <h1>Fanout</h1>
      <form onSubmit={onSubmit} style={{ display: "grid", gap: 12 }}>
        <label>
          Password
          <input name="password" type="password" required autoFocus style={{ display: "block", width: "100%", padding: 8 }} />
        </label>
        <button type="submit" disabled={busy} style={{ padding: 8 }}>
          {busy ? "Signing in..." : "Sign in"}
        </button>
        {error && (
          <p role="alert" style={{ color: "crimson", margin: 0 }}>
            {error}
          </p>
        )}
      </form>
    </main>
  );
}
