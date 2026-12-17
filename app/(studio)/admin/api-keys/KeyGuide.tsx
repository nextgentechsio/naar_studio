"use client";

import Link from "next/link";
import { useState } from "react";
import {
  CodeBlock,
  downloadText,
  QuickstartCode,
} from "@/app/(studio)/developers/CodeExample";
import { Modal } from "@/app/components/ui/Modal";
import { Button, cx } from "@/app/components/ui/primitives";
import { API_ORIGIN, ENV_NAME, envSnippet, EXAMPLES, guideMarkdown } from "@/lib/api-keys/guide";
import type { ApiKeyPlatform, PublicApiKey } from "@/lib/api-keys/shared";

// --------------------------------------------------
// HOW TO USE THIS KEY
//
// Three steps written for one key (its platforms and
// default project): in the dialog that shows a new
// secret, and from "How to use" later, when the secret
// is no longer known.
// --------------------------------------------------

const PLATFORM_LABELS: Record<ApiKeyPlatform, string> = {
  replicate: "Replicate",
  higgsfield: "Higgsfield",
  elevenlabs: "ElevenLabs",
};

const inlineCode = "rounded bg-raised px-1 py-0.5 font-mono text-[0.9em] text-fg";

function GuideStep({ number, title, children }: { number: number; title: string; children: React.ReactNode }) {
  return (
    <section className="flex gap-3">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent">
        {number}
      </span>
      <div className="min-w-0 flex-1 space-y-2">
        <h3 className="pt-0.5 text-sm font-semibold text-fg">{title}</h3>
        {children}
      </div>
    </section>
  );
}

export function KeySteps({ apiKey: key, secret }: { apiKey: PublicApiKey; secret?: string }) {
  const [platform, setPlatform] = useState<ApiKeyPlatform>(key.platforms[0] ?? "replicate");
  const [windows, setWindows] = useState(false);
  const example = EXAMPLES[platform];
  const env = envSnippet(secret ?? `${key.prefix}…`);

  return (
    <div className="space-y-5">
      <GuideStep number={1} title="Save the key on the computer or server that will use it">
        <div className="flex gap-1">
          {([[false, "Mac / Linux"], [true, "Windows"]] as const).map(([value, label]) => (
            <button
              key={label}
              type="button"
              aria-pressed={windows === value}
              onClick={() => setWindows(value)}
              className={cx(
                "rounded-md px-2 py-0.5 text-xs font-medium transition-colors",
                windows === value ? "bg-raised text-fg" : "text-fg-subtle hover:text-fg"
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <CodeBlock code={windows ? env.powershell : env.shell} />
        {!secret && (
          <p className="text-xs text-fg-subtle">
            Put the full secret here. It was shown once, when the key was made; if it&rsquo;s lost, use Rotate to get a new one.
          </p>
        )}
      </GuideStep>

      <GuideStep number={2} title={`Make ${example.makes}`}>
        {key.platforms.length > 1 && (
          <div role="tablist" aria-label="Platform" className="flex flex-wrap gap-1.5">
            {key.platforms.map((value) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={platform === value}
                onClick={() => setPlatform(value)}
                className={cx(
                  "rounded-full border px-2.5 py-0.5 text-xs font-medium transition-colors",
                  platform === value ? "border-accent bg-accent-soft text-accent" : "border-line text-fg-muted hover:text-fg"
                )}
              >
                {PLATFORM_LABELS[value]}
              </button>
            ))}
          </div>
        )}
        <QuickstartCode example={example} project={key.projects[0]?.name} maxHeight="max-h-60" />
        <p className="text-xs text-fg-subtle">
          This is a real run: {example.cost}, charged to {key.projects[0] ? `"${key.projects[0].name}"` : "the key's project"}.
        </p>
      </GuideStep>

      <GuideStep number={3} title="Go further">
        <p className="text-sm text-fg-muted">
          <code className={inlineCode}>GET /api/v1/models</code> lists the models and their inputs, and{" "}
          <code className={inlineCode}>GET /api/v1/usage</code> shows what the key has spent
          {key.monthlyCapUsd ? ` of its $${key.monthlyCapUsd} a month` : ""}. The{" "}
          <Link href="/developers" target="_blank" className="font-medium text-accent hover:underline">
            full API guide
          </Link>{" "}
          has every endpoint, file uploads and errors.
        </p>
      </GuideStep>
    </div>
  );
}

// The guide as a file for whoever writes the code; it
// never includes the secret
export function DownloadKeyGuide({ apiKey: key }: { apiKey: PublicApiKey }) {
  const slug = key.name.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase() || "key";

  return (
    <Button
      icon="download"
      title="A setup guide for a developer. It doesn't include the secret: send that separately."
      onClick={() => downloadText(`naar-studio-api-${slug}.md`, guideMarkdown(API_ORIGIN, key))}
    >
      Download guide
    </Button>
  );
}

export default function KeyGuideDialog({ apiKey: key, onClose }: { apiKey: PublicApiKey; onClose: () => void }) {
  return (
    <Modal
      title={`How to use "${key.name}"`}
      subtitle={`Set ${ENV_NAME} once, then run the example. It's written for this key's platforms and project.`}
      size="xl"
      onClose={onClose}
    >
      {(close) => (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-1">
            <KeySteps apiKey={key} />
          </div>
          <div className="flex justify-end gap-2 border-t border-line px-5 py-3">
            <DownloadKeyGuide apiKey={key} />
            <Button variant="primary" onClick={close}>
              Done
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
