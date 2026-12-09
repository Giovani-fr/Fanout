"use client";

import { useState } from "react";
import type { PostView } from "@/lib/post-view";
import { formatBaseText } from "@/lib/post-text-format";
import { PLATFORM_LABEL } from "../../status-badge";

const blockStyle = {
  border: "1px solid #ddd",
  borderRadius: 6,
  padding: 12,
  marginTop: 12,
} as const;

const headerStyle = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 12,
  marginBottom: 8,
} as const;

const preStyle = {
  margin: 0,
  padding: 10,
  background: "#f6f8fa",
  borderRadius: 4,
  whiteSpace: "pre-wrap" as const,
  wordBreak: "break-word" as const,
  fontFamily: "inherit",
  fontSize: 14,
};

export function PostTexts({ post }: { post: PostView }) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState("");

  async function copyText(key: string, text: string) {
    setCopyError("");
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 2000);
    } catch {
      setCopyError("Could not copy text to clipboard.");
    }
  }

  const baseText = formatBaseText({
    title: post.title,
    description: post.description,
    hashtags: post.hashtags,
  });

  return (
    <details style={{ marginTop: 24 }}>
      <summary style={{ cursor: "pointer", fontWeight: 600 }}>
        Texts &amp; captions (copy for manual posting)
      </summary>

      {copyError && (
        <p role="alert" style={{ color: "crimson", marginTop: 8 }}>
          {copyError}
        </p>
      )}

      {post.targets.map((target) => {
        const key = `target:${target.id}`;
        const text = target.textPreview;
        return (
          <div key={key} style={blockStyle}>
            <div style={headerStyle}>
              <strong>{PLATFORM_LABEL[target.platform]}</strong>
              <button type="button" onClick={() => copyText(key, text)} disabled={!text}>
                {copiedKey === key ? "Copied!" : "Copy"}
              </button>
            </div>
            <pre style={preStyle}>{text || "(empty)"}</pre>
          </div>
        );
      })}

      {post.suggestions.map((suggestion) => {
        const key = `suggestion:${suggestion.platform}`;
        const text = suggestion.textPreview;
        return (
          <div key={key} style={blockStyle}>
            <div style={headerStyle}>
              <div>
                <strong>{PLATFORM_LABEL[suggestion.platform]}</strong>{" "}
                <small style={{ color: "#666" }}>Suggested (not published)</small>
              </div>
              <button type="button" onClick={() => copyText(key, text)} disabled={!text}>
                {copiedKey === key ? "Copied!" : "Copy"}
              </button>
            </div>
            <pre style={preStyle}>{text || "(empty)"}</pre>
          </div>
        );
      })}

      <div style={blockStyle}>
        <div style={headerStyle}>
          <strong>Original base text</strong>
          <button type="button" onClick={() => copyText("base", baseText)} disabled={!baseText}>
            {copiedKey === "base" ? "Copied!" : "Copy"}
          </button>
        </div>
        <pre style={preStyle}>{baseText || "(empty)"}</pre>
      </div>
    </details>
  );
}
