"use client";

import { useState } from "react";
import { Icon } from "@/app/components/ui/Icon";
import { cx } from "@/app/components/ui/primitives";
import { API_ORIGIN, GUIDE_LANGUAGES, quickstart, type GuideExample, type GuideLanguage } from "@/lib/api-keys/guide";

// Saves text as a file
export function downloadText(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // The code is selectable
    }
  }

  return (
    <button
      type="button"
      onClick={() => void copy()}
      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-fg-muted transition-colors hover:bg-raised hover:text-fg"
    >
      <Icon name={copied ? "check" : "copy"} size={14} />
      {copied ? "Copied" : label}
    </button>
  );
}

// One block of code with a copy button
export function CodeBlock({ code, className }: { code: string; className?: string }) {
  return (
    <div className={cx("overflow-hidden rounded-xl border border-line bg-sunken", className)}>
      <div className="flex justify-end border-b border-line px-1.5 py-1">
        <CopyButton text={code} />
      </div>
      <pre className="overflow-auto p-3 font-mono text-xs leading-5 text-fg">{code}</pre>
    </div>
  );
}

// The start-wait-download script, in the chosen language
export function QuickstartCode({
  example,
  project,
  maxHeight = "max-h-96",
}: {
  example: GuideExample;
  project?: string;
  maxHeight?: string;
}) {
  const [language, setLanguage] = useState<GuideLanguage>("curl");
  const code = quickstart({ origin: API_ORIGIN, example, project }, language);

  return (
    <div className="overflow-hidden rounded-xl border border-line bg-sunken">
      <div className="flex items-center justify-between gap-2 border-b border-line py-1 pl-1.5 pr-1.5">
        <div role="tablist" aria-label="Language" className="flex gap-1">
          {GUIDE_LANGUAGES.map(([value, label]) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={language === value}
              onClick={() => setLanguage(value)}
              className={cx(
                "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                language === value ? "bg-raised text-fg" : "text-fg-subtle hover:text-fg"
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <CopyButton text={code} />
      </div>
      <pre className={cx("overflow-auto p-3 font-mono text-xs leading-5 text-fg", maxHeight)}>{code}</pre>
    </div>
  );
}
