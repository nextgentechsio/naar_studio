import { describe, expect, it } from "vitest";
import { API_ORIGIN, ENV_NAME, envSnippet, EXAMPLES, GUIDE_LANGUAGES, guideMarkdown, quickstart } from "@/lib/api-keys/guide";
import { API_KEY_PLATFORMS } from "@/lib/api-keys/shared";

const origin = API_ORIGIN;

describe("API key guide", () => {
  it("has a runnable example for every platform and language, reading the key from the environment", () => {
    for (const platform of API_KEY_PLATFORMS) {
      for (const [language] of GUIDE_LANGUAGES) {
        const code = quickstart({ origin, example: EXAMPLES[platform], project: "Acme" }, language);
        expect(code).toContain("https://studio.naar.io/api/v1");
        expect(code).toContain(EXAMPLES[platform].model);
        expect(code).toContain("Acme");
        expect(code).toContain(ENV_NAME);
        expect(code).not.toContain("naar_live_");
      }
    }
  });

  it("names the platform only when it isn't Replicate (the default), and the project only when known", () => {
    const replicate = quickstart({ origin, example: EXAMPLES.replicate }, "curl");
    expect(replicate).not.toContain('"platform"');
    expect(replicate).not.toContain('"project"');
    expect(quickstart({ origin, example: EXAMPLES.higgsfield }, "curl")).toContain('"platform":"higgsfield"');
  });

  it("quotes a project name safely for the shell and drops a trailing slash", () => {
    const code = quickstart({ origin: `${origin}/`, example: EXAMPLES.replicate, project: "Priya's shoot" }, "curl");
    expect(code).toContain(`"project":"Priya'\\''s shoot"`);
    expect(code).not.toContain("io//api");
  });

  it("writes the key in an env line only where it's given", () => {
    expect(envSnippet("naar_live_abc").shell).toBe(`export ${ENV_NAME}="naar_live_abc"`);
    expect(envSnippet("naar_live_abc").powershell).toBe(`$env:${ENV_NAME} = "naar_live_abc"`);
  });

  it("builds a guide for one key: its platforms, project and cap, never its secret", () => {
    const text = guideMarkdown(origin, {
      name: "Acme website",
      prefix: "naar_live_Ab12",
      platforms: ["elevenlabs", "replicate"],
      projects: [{ name: "Acme spring" }, { name: "Acme summer" }],
      monthlyCapUsd: 25,
      concurrency: 3,
      expiresAt: "2027-01-31T00:00:00.000Z",
    });
    expect(text).toContain("Acme website");
    expect(text).toContain("ElevenLabs, Replicate");
    expect(text).toContain("Acme spring, Acme summer (the first is the default)");
    expect(text).toContain("$25");
    expect(text).toContain("2027-01-31");
    // Examples use the key's first platform and project
    expect(text).toContain(EXAMPLES.elevenlabs.model);
    expect(text).toContain("sent to you separately");
    expect(text).toContain("/api/v1/billing/statement");
  });
});
