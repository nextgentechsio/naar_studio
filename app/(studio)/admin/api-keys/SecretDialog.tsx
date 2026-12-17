"use client";

import { useState } from "react";
import { Modal } from "@/app/components/ui/Modal";
import { Button } from "@/app/components/ui/primitives";
import type { PublicApiKey } from "@/lib/api-keys/shared";
import { DownloadKeyGuide, KeySteps } from "./KeyGuide";

// --------------------------------------------------
// THE SECRET, SHOWN ONCE, AND HOW TO USE IT
// --------------------------------------------------

export default function SecretDialog({
  apiKey: key,
  secret,
  rotated,
  onClose,
}: {
  apiKey: PublicApiKey;
  secret: string;
  rotated: boolean;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // The field is selectable
    }
  }

  return (
    <Modal
      title={rotated ? `New secret for "${key.name}"` : `API key "${key.name}" created`}
      subtitle="Copy it now. For safety it's shown only once; after this only its first characters are kept."
      size="xl"
      onClose={onClose}
    >
      {(close) => (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 pb-5 pt-1">
            <div className="flex items-center gap-2 rounded-xl border border-accent/30 bg-accent-soft p-3">
              <code className="min-w-0 flex-1 select-all break-all font-mono text-sm text-fg">{secret}</code>
              <Button size="sm" variant="primary" icon={copied ? "check" : "copy"} onClick={() => void copy()}>
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>

            <h2 className="text-sm font-semibold text-fg">How to use it</h2>
            <KeySteps apiKey={key} secret={secret} />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">
            <label className="mr-auto flex items-center gap-2 text-sm text-fg">
              <input type="checkbox" checked={saved} onChange={(event) => setSaved(event.target.checked)} className="h-4 w-4 accent-accent" />
              I&rsquo;ve saved this key somewhere safe
            </label>
            <DownloadKeyGuide apiKey={key} />
            <Button variant="primary" disabled={!saved} onClick={close}>
              Done
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
