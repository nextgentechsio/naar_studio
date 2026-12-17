import type { ApiKeyPlatform } from "./shared";

// --------------------------------------------------
// HOW TO USE A KEY (the guide's examples)
//
// Ready-to-run code for the key dialog, /developers and
// the downloadable guide, all from here so they never
// disagree with docs/api-keys/API.md. The secret is only
// ever in an example when it's passed in (the one-time
// dialog); everywhere else it's read from NAAR_API_KEY.
// --------------------------------------------------

export const GUIDE_LANGUAGES = [
  ["curl", "cURL"],
  ["javascript", "JavaScript"],
  ["python", "Python"],
] as const;
export type GuideLanguage = (typeof GUIDE_LANGUAGES)[number][0];

export const ENV_NAME = "NAAR_API_KEY";

// The address every example uses, wherever the guide is
// opened from (a preview or a local copy included)
export const API_ORIGIN = "https://studio.naar.io";

export type GuideExample = {
  platform: ApiKeyPlatform;
  model: string;
  input: Record<string, unknown>;
  // What it makes, in words
  makes: string;
  // Roughly what one run costs, in words
  cost: string;
};

// One simple model per platform, at its cheapest settings
export const EXAMPLES: Record<ApiKeyPlatform, GuideExample> = {
  replicate: {
    platform: "replicate",
    model: "google/nano-banana",
    input: { prompt: "a red bicycle against a white wall" },
    makes: "an image",
    cost: "about $0.04",
  },
  higgsfield: {
    platform: "higgsfield",
    model: "bytedance/seedance-2.5/text-to-video",
    input: { prompt: "slow pan across a misty tea estate at sunrise", duration: 5, resolution: "480p" },
    makes: "a video",
    cost: "about $1",
  },
  elevenlabs: {
    platform: "elevenlabs",
    model: "sound/eleven_text_to_sound_v2",
    input: { prompt: "rain on a tin roof", duration_seconds: 5 },
    makes: "a sound",
    cost: "about $0.01",
  },
};

export type GuideContext = {
  // e.g. https://studio.naar.io (no trailing slash)
  origin: string;
  example: GuideExample;
  // The key's default project (optional in a request)
  project?: string;
};

const apiBase = (origin: string) => `${origin.replace(/\/+$/, "")}/api/v1`;

function startBody(ctx: GuideContext) {
  return {
    ...(ctx.example.platform !== "replicate" && { platform: ctx.example.platform }),
    model: ctx.example.model,
    input: ctx.example.input,
    ...(ctx.project && { project: ctx.project }),
  };
}

// Shell-quoted JSON for curl -d '…'
const shellJson = (value: unknown) => `'${JSON.stringify(value).replace(/'/g, "'\\''")}'`;

// Setting the key once, so examples never contain it
export function envSnippet(secret: string): { shell: string; powershell: string } {
  return {
    shell: `export ${ENV_NAME}="${secret}"`,
    powershell: `$env:${ENV_NAME} = "${secret}"`,
  };
}

// Start, wait, download: a whole script per language
export function quickstart(ctx: GuideContext, language: GuideLanguage): string {
  const base = apiBase(ctx.origin);
  const body = startBody(ctx);

  if (language === "curl") {
    return `# 1. Start a run: the reply has its "id"
curl -X POST ${base}/generations \\
  -H "Authorization: Bearer $${ENV_NAME}" \\
  -H "Content-Type: application/json" \\
  -d ${shellJson(body)}

# 2. Every couple of seconds, until "status" is "succeeded"
curl ${base}/generations/RUN_ID \\
  -H "Authorization: Bearer $${ENV_NAME}"

# 3. Download the result (output.url in the reply)
curl -L -o result ${base}/generations/RUN_ID/output \\
  -H "Authorization: Bearer $${ENV_NAME}"`;
  }

  if (language === "javascript") {
    return `// Node 18 or later: node run.mjs
import { writeFile } from "node:fs/promises";

const BASE = "${base}";
const headers = {
  Authorization: \`Bearer \${process.env.${ENV_NAME}}\`,
  "Content-Type": "application/json",
};

// 1. Start a run
const started = await fetch(\`\${BASE}/generations\`, {
  method: "POST",
  headers,
  body: JSON.stringify(${JSON.stringify(body, null, 2).replace(/\n/g, "\n  ")}),
});
let run = await started.json();
if (!started.ok) throw new Error(run.error.message);

// 2. Check every 2 seconds until it finishes
const id = run.id;
while (!["succeeded", "failed", "canceled"].includes(run.status)) {
  await new Promise((resolve) => setTimeout(resolve, 2000));
  const checked = await fetch(\`\${BASE}/generations/\${id}\`, { headers });
  run = await checked.json();
  // 429: too many requests, just wait and check again
  if (!checked.ok && checked.status !== 429) throw new Error(run.error.message);
}
if (run.status !== "succeeded") throw new Error(run.error ?? run.status);

// 3. Download the result
const file = await fetch(run.output.url, { headers });
const type = run.output.contentType ?? "application/bin";
const name = \`result.\${type.split("/")[1].replace("mpeg", "mp3").replace("jpeg", "jpg")}\`;
await writeFile(name, Buffer.from(await file.arrayBuffer()));
console.log(\`Saved \${name} · cost $\${run.costUsd}\`);`;
  }

  const pyBody = JSON.stringify(body, null, 4)
    .replace(/\btrue\b/g, "True")
    .replace(/\bfalse\b/g, "False")
    .replace(/\bnull\b/g, "None");

  return `# Python 3 with requests: pip install requests
import os, time, requests

BASE = "${base}"
headers = {"Authorization": f"Bearer {os.environ['${ENV_NAME}']}"}

# 1. Start a run
started = requests.post(f"{BASE}/generations", headers=headers, json=${pyBody})
run = started.json()
if not started.ok:
    raise SystemExit(run["error"]["message"])

# 2. Check every 2 seconds until it finishes
run_id = run["id"]
while run.get("status") not in ("succeeded", "failed", "canceled"):
    time.sleep(2)
    checked = requests.get(f"{BASE}/generations/{run_id}", headers=headers)
    run = checked.json()
    # 429: too many requests, just wait and check again
    if not checked.ok and checked.status_code != 429:
        raise SystemExit(run["error"]["message"])
if run["status"] != "succeeded":
    raise SystemExit(run["error"] or run["status"])

# 3. Download the result
file = requests.get(run["output"]["url"], headers=headers)
kind = run["output"]["contentType"] or "application/bin"
name = "result." + kind.split("/")[1].replace("mpeg", "mp3").replace("jpeg", "jpg")
with open(name, "wb") as out:
    out.write(file.content)
print(f"Saved {name} · cost \${run['costUsd']}")`;
}

// The calls worth knowing, for the reference list
export const ENDPOINTS: { method: string; path: string; does: string }[] = [
  { method: "POST", path: "/generations", does: "Start a run: platform, model, input, project" },
  { method: "GET", path: "/generations/:id", does: "A run's status, output and cost (poll this)" },
  { method: "GET", path: "/generations/:id/output", does: "Download the run's file" },
  { method: "POST", path: "/generations/:id/cancel", does: "Stop a running run" },
  { method: "GET", path: "/generations", does: "This key's runs, newest first (?limit=&cursor=&status=)" },
  { method: "GET", path: "/models", does: "Models the key may run (?platform=); &model=<id> gives its inputs" },
  { method: "POST", path: "/files", does: "Upload an input image, video or audio (multipart, field \"file\")" },
  { method: "GET", path: "/usage", does: "This month's spend, runs and cap (?month=YYYY-MM)" },
  { method: "GET", path: "/billing", does: "Spend for a period by platform, model, project and day" },
  { method: "GET", path: "/billing/charges", does: "Every charge, newest first" },
  { method: "GET", path: "/billing/statement", does: "A CSV statement for a month (?month=YYYY-MM)" },
];

export const ERRORS: { status: string; codes: string; meaning: string }[] = [
  { status: "400", codes: "invalid_request, invalid_json", meaning: "Something in the request is wrong" },
  { status: "401", codes: "missing / invalid / expired / revoked_api_key", meaning: "Check the key and the Authorization header" },
  { status: "402", codes: "spend_cap_reached", meaning: "The key's monthly cap is used up" },
  { status: "403", codes: "platform_not_allowed, project_not_allowed", meaning: "The key can't use that platform or project" },
  { status: "422", codes: "invalid_input", meaning: "The model rejected the input: check /models?model=<id>" },
  { status: "429", codes: "rate_limited, too_many_runs", meaning: "Slow down: wait for Retry-After seconds" },
  { status: "5xx", codes: "provider_error, server_error", meaning: "Try again in a moment" },
];

export type GuideKey = {
  name: string;
  prefix: string;
  platforms: ApiKeyPlatform[];
  projects: { name: string }[];
  monthlyCapUsd: number | null;
  concurrency: number;
  expiresAt: string | null;
};

const PLATFORM_NAMES: Record<ApiKeyPlatform, string> = {
  replicate: "Replicate",
  higgsfield: "Higgsfield",
  elevenlabs: "ElevenLabs",
};

// A guide to hand to whoever writes the code. Never holds
// the secret: that goes to them separately.
export function guideMarkdown(origin: string, key?: GuideKey): string {
  const platforms = key?.platforms.length ? key.platforms : (["replicate"] as ApiKeyPlatform[]);
  const example = EXAMPLES[platforms[0]];
  const ctx: GuideContext = { origin, example, project: key?.projects[0]?.name };
  const base = apiBase(origin);
  const lines: string[] = [];

  lines.push(`# Naar Studio API: getting started`, "");
  if (key) {
    lines.push(
      `## Your key`,
      "",
      `- **Name:** ${key.name} (starts \`${key.prefix}\`)`,
      `- **Platforms:** ${key.platforms.map((p) => PLATFORM_NAMES[p]).join(", ")}`,
      `- **Projects:** ${key.projects.map((p) => p.name).join(", ") || "none"}${key.projects.length > 1 ? " (the first is the default)" : ""}`,
      `- **Monthly cap:** ${key.monthlyCapUsd === null ? "none" : `$${key.monthlyCapUsd}`}`,
      `- **Runs at once:** ${key.concurrency}`,
      ...(key.expiresAt ? [`- **Expires:** ${key.expiresAt.slice(0, 10)}`] : []),
      "",
      `The secret itself (\`${key.prefix}…\`) is sent to you separately. Keep it out of code, chats and repositories.`,
      "",
    );
  }
  lines.push(
    `## 1. Set the key`,
    "",
    `Store it as an environment variable, so it never appears in your code:`,
    "",
    "```sh",
    `export ${ENV_NAME}="naar_live_…"`,
    "```",
    "",
    `Every request sends it as \`Authorization: Bearer <key>\`. The API is at \`${base}\`.`,
    "",
    `## 2. Make ${example.makes}`,
    "",
    `A run is started, checked until it finishes, then its file is downloaded. This example is a real run and costs ${example.cost}.`,
    "",
  );
  for (const [language, label] of GUIDE_LANGUAGES) {
    const fence = language === "curl" ? "sh" : language;
    lines.push(`### ${label}`, "", "```" + fence, quickstart(ctx, language), "```", "");
  }
  lines.push(
    `## 3. Other models`,
    "",
    `\`GET ${base}/models?platform=${example.platform}\` lists the models with their prices; add \`&model=<id>\` to see a model's inputs.`,
    `Input files: upload with \`POST /files\` and pass the returned \`url\` in the input, or pass any public URL.`,
    "",
    `## 4. Spend`,
    "",
    `Every run is charged at the platform's price, with no markup. \`GET /usage\` gives this month's spend${key?.monthlyCapUsd ? ` and what's left of the $${key.monthlyCapUsd} cap` : ""}; \`GET /billing/statement?month=YYYY-MM\` a CSV statement.`,
    "",
    `## Endpoints`,
    "",
    `| Method | Path | What it does |`,
    `|---|---|---|`,
    ...ENDPOINTS.map((e) => `| ${e.method} | \`/api/v1${e.path}\` | ${e.does} |`),
    "",
    `## Errors`,
    "",
    `Every error looks like \`{ "error": { "code": "…", "message": "…" } }\`.`,
    "",
    `| Status | Code | Meaning |`,
    `|---|---|---|`,
    ...ERRORS.map((e) => `| ${e.status} | ${e.codes} | ${e.meaning} |`),
    "",
    `Limits: 60 requests a minute per key, and ${key ? key.concurrency : "a set number of"} runs at once.`,
    "",
  );
  return lines.join("\n");
}
