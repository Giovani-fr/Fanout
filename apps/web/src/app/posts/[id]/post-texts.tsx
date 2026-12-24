"use client";

import { useState } from "react";
import type { PostView } from "@/lib/post-view";
import { formatBaseText } from "@/lib/post-text-format";
import { PLATFORM_LABEL } from "../../status-badge";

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
    <details className="texts-panel">
      <summary>Texts &amp; captions (copy for manual posting)</summary>

      <div className="texts-panel-body">
        {copyError && (
          <p role="alert" className="alert alert-error">
            {copyError}
          </p>
        )}

        {post.targets.map((target) => {
          const key = `target:${target.id}`;
          const text = target.textPreview;
          return (
            <div key={key} className="text-block">
              <div className="text-block-head">
                <strong className="text-block-title">{PLATFORM_LABEL[target.platform]}</strong>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyText(key, text)} disabled={!text}>
                  {copiedKey === key ? "Copied!" : "Copy"}
                </button>
              </div>
              <pre className="text-pre">{text || "(empty)"}</pre>
            </div>
          );
        })}

        {post.suggestions.map((suggestion) => {
          const key = `suggestion:${suggestion.platform}`;
          const text = suggestion.textPreview;
          return (
            <div key={key} className="text-block">
              <div className="text-block-head">
                <div className="text-block-title">
                  <strong>{PLATFORM_LABEL[suggestion.platform]}</strong>
                  <span className="badge badge-neutral">Suggested (not published)</span>
                </div>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyText(key, text)} disabled={!text}>
                  {copiedKey === key ? "Copied!" : "Copy"}
                </button>
              </div>
              <pre className="text-pre">{text || "(empty)"}</pre>
            </div>
          );
        })}

        <div className="text-block">
          <div className="text-block-head">
            <strong className="text-block-title">Original base text</strong>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => copyText("base", baseText)} disabled={!baseText}>
              {copiedKey === "base" ? "Copied!" : "Copy"}
            </button>
          </div>
          <pre className="text-pre">{baseText || "(empty)"}</pre>
        </div>
      </div>
    </details>
  );
}
