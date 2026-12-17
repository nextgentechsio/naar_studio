"use client";

import Link from "next/link";
import { useState } from "react";
import { useStudio } from "@/app/(studio)/_components/StudioProvider";
import { Button, cx, PageHeader } from "@/app/components/ui/primitives";
import { canManageUsers } from "@/lib/auth/roles";
import { API_KEY_PLATFORMS, type ApiKeyPlatform } from "@/lib/api-keys/shared";
import { API_ORIGIN, ENDPOINTS, ENV_NAME, ERRORS, EXAMPLES, envSnippet, guideMarkdown } from "@/lib/api-keys/guide";
import { CodeBlock, downloadText, QuickstartCode } from "./CodeExample";

// --------------------------------------------------
// API GUIDE: how to use a Naar Studio API key
// --------------------------------------------------

const PLATFORM_LABELS: Record<ApiKeyPlatform, string> = {
  replicate: "Replicate",
  higgsfield: "Higgsfield",
  elevenlabs: "ElevenLabs",
};

function Step({ number, title, children }: { number: number; title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-surface p-5">
      <div className="mb-3 flex items-center gap-3">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent-soft text-sm font-semibold text-accent">
          {number}
        </span>
        <h2 className="text-base font-semibold text-fg">{title}</h2>
      </div>
      <div className="space-y-3 text-sm text-fg-muted">{children}</div>
    </section>
  );
}

const inlineCode = "rounded bg-raised px-1 py-0.5 font-mono text-[0.85em] text-fg";

export default function DevelopersView() {
  const { currentUser } = useStudio();
  const [platform, setPlatform] = useState<ApiKeyPlatform>("replicate");
  const example = EXAMPLES[platform];

  return (
    <div className="mx-auto max-w-4xl space-y-6">
      <PageHeader
        eyebrow="Developers"
        title="API guide"
        description="Generate from your own scripts, apps and websites with a Naar Studio API key."
        actions={
          <div className="flex flex-wrap gap-2">
            {canManageUsers(currentUser) && (
              <Link
                href="/admin/api-keys"
                className="inline-flex h-10 items-center rounded-lg border border-line-strong bg-surface px-4 text-sm font-medium text-fg transition-colors hover:bg-raised"
              >
                API keys
              </Link>
            )}
            <Button icon="download" onClick={() => downloadText("naar-studio-api-guide.md", guideMarkdown(API_ORIGIN))}>
              Download guide
            </Button>
          </div>
        }
      />

      <Step number={1} title="Save your key">
        <p>
          Keep the key in an environment variable called <code className={inlineCode}>{ENV_NAME}</code>, never in your code or a
          repository. Anyone who has it can spend on your account.
        </p>
        <CodeBlock code={`# macOS / Linux\n${envSnippet("naar_live_…").shell}\n\n# Windows PowerShell\n${envSnippet("naar_live_…").powershell}`} />
        <p>
          Every request sends it in one header: <code className={inlineCode}>Authorization: Bearer &lt;key&gt;</code>
        </p>
      </Step>

      <Step number={2} title="Make something">
        <p>
          A run is started, checked every couple of seconds until it finishes, then its file is downloaded. Pick a platform your
          key has:
        </p>
        <div role="tablist" aria-label="Platform" className="flex flex-wrap gap-2">
          {API_KEY_PLATFORMS.map((value) => (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={platform === value}
              onClick={() => setPlatform(value)}
              className={cx(
                "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                platform === value
                  ? "border-accent bg-accent-soft text-accent"
                  : "border-line text-fg-muted hover:border-line-strong hover:text-fg"
              )}
            >
              {PLATFORM_LABELS[value]}
            </button>
          ))}
        </div>
        <p>
          This makes {example.makes} with <code className={inlineCode}>{example.model}</code>. It&rsquo;s a real run, {example.cost},
          charged to the key&rsquo;s project.
        </p>
        <QuickstartCode key={platform} example={example} />
      </Step>

      <Step number={3} title="Choose a model and its inputs">
        <p>
          List the models your key can run, with their prices, and see any model&rsquo;s inputs before using it:
        </p>
        <CodeBlock
          code={`curl "${API_ORIGIN}/api/v1/models?platform=${platform}" \\\n  -H "Authorization: Bearer $${ENV_NAME}"\n\ncurl "${API_ORIGIN}/api/v1/models?platform=${platform}&model=${example.model}" \\\n  -H "Authorization: Bearer $${ENV_NAME}"`}
        />
        <p>
          For image or audio inputs, send a public URL, or upload a file with <code className={inlineCode}>POST /api/v1/files</code>{" "}
          and use the <code className={inlineCode}>url</code> it returns.
        </p>
      </Step>

      <Step number={4} title="Keep an eye on the spend">
        <p>
          You pay what the platform charges, with no markup. If the key has a monthly cap, runs are refused once it&rsquo;s
          reached.
        </p>
        <CodeBlock
          code={`# This month so far, and what's left of the cap\ncurl "${API_ORIGIN}/api/v1/usage" -H "Authorization: Bearer $${ENV_NAME}"\n\n# A month's statement as a CSV file\ncurl -o statement.csv "${API_ORIGIN}/api/v1/billing/statement?month=${new Date().toISOString().slice(0, 7)}" \\\n  -H "Authorization: Bearer $${ENV_NAME}"`}
        />
      </Step>

      <section className="overflow-hidden rounded-2xl border border-line bg-surface">
        <h2 className="border-b border-line px-5 py-4 font-semibold text-fg">All endpoints</h2>
        <div className="divide-y divide-line">
          {ENDPOINTS.map((endpoint) => (
            <div key={`${endpoint.method} ${endpoint.path}`} className="grid gap-1 px-5 py-3 sm:grid-cols-[4rem_15rem_1fr] sm:items-baseline">
              <span className={cx("font-mono text-xs font-semibold", endpoint.method === "POST" ? "text-accent" : "text-fg-muted")}>
                {endpoint.method}
              </span>
              <code className="font-mono text-xs text-fg">/api/v1{endpoint.path}</code>
              <span className="text-sm text-fg-muted">{endpoint.does}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="overflow-hidden rounded-2xl border border-line bg-surface">
        <h2 className="border-b border-line px-5 py-4 font-semibold text-fg">If something goes wrong</h2>
        <div className="divide-y divide-line">
          {ERRORS.map((error) => (
            <div key={error.status} className="grid gap-1 px-5 py-3 sm:grid-cols-[4rem_19rem_1fr] sm:items-baseline">
              <span className="font-mono text-xs font-semibold text-fg">{error.status}</span>
              <code className="break-words font-mono text-xs text-fg-muted">{error.codes}</code>
              <span className="text-sm text-fg-muted">{error.meaning}</span>
            </div>
          ))}
        </div>
        <p className="border-t border-line px-5 py-3 text-xs text-fg-subtle">
          Every error has the shape <code className={inlineCode}>{`{ "error": { "code", "message" } }`}</code>. Limits: 60 requests a
          minute per key, and a set number of runs at once.
        </p>
      </section>
    </div>
  );
}
