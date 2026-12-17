import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api, closeDb, createUser, db, loginRoot } from "./helpers";

// --------------------------------------------------
// Admins download spend as CSV: by project, user,
// model, or every entry, following the page's filters.
// Plain users can't.
// --------------------------------------------------

let admin: Awaited<ReturnType<typeof createUser>>;
let alice: Awaited<ReturnType<typeof createUser>>;
let bob: Awaited<ReturnType<typeof createUser>>;
const tag = Date.now().toString(36);
const projectA = `p-export-a-${tag}`;
const projectB = `p-export-b-${tag}`;

beforeAll(async () => {
  const root = await loginRoot();
  admin = await createUser(root, "admin");
  alice = await createUser(root, "user");
  bob = await createUser(root, "user");

  const entry = (
    id: string,
    user: typeof alice,
    projectId: string,
    projectName: string,
    model: string,
    amountUsd: number | null,
    at: string,
    provider = "replicate",
  ) => ({
    _id: `${id}-${tag}`, generationId: `${id}-${tag}`, userId: user.id, userName: user.username,
    projectId, projectName, provider, model, amountUsd, currency: "USD", pricingSource: "estimated",
    incurredAt: new Date(at), createdAt: new Date(at),
  });

  await (await db()).collection("expenses").insertMany([
    entry("e1", alice, projectA, "Alpha", "google/nano-banana", 1.5, "2026-11-02T06:00:00Z"),
    entry("e2", alice, projectA, "Alpha", "google/nano-banana", 0.5, "2026-11-03T06:00:00Z"),
    entry("e3", bob, projectA, "Alpha", "kwaivgi/kling-v3", 4, "2026-11-04T06:00:00Z", "higgsfield"),
    // A name a spreadsheet would run as a formula
    entry("e4", bob, projectB, "=HYPERLINK(\"x\")", "kwaivgi/kling-v3", null, "2026-11-05T06:00:00Z", "higgsfield"),
    // Outside the date range below
    entry("e5", alice, projectB, "=HYPERLINK(\"x\")", "google/nano-banana", 9, "2026-10-01T06:00:00Z"),
  ] as never[]);
});

afterAll(closeDb);

const download = (session: typeof admin.session, query: string) =>
  api(`/api/expenses/export?${query}`, { session });

// Rows of a CSV without its BOM, header first
const rows = (text: unknown) =>
  String(text).replace(/^﻿/, "").trim().split("\r\n");

describe("spend export", () => {
  it("gives admins spend by project, as a named CSV file", async () => {
    const response = await download(admin.session, `by=project&user=${alice.id}&label=2026-11`);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="naar-studio-spend-by-project-2026-11.csv"',
    );
    expect(rows(response.data.raw)).toEqual([
      "project,amount_usd,runs,unpriced_runs,project_id",
      `"'=HYPERLINK(""x"")",9.0000,1,0,${projectB}`,
      `Alpha,2.0000,2,0,${projectA}`,
    ]);
  });

  it("gives spend by user, by model and every entry for a project and date range", async () => {
    const range = `project=${projectA}&from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z`;

    const byUser = rows((await download(admin.session, `by=user&${range}`)).data.raw);
    expect(byUser[0]).toBe("user,amount_usd,runs,unpriced_runs,user_id");
    expect(byUser.slice(1)).toEqual([
      `${bob.username},4.0000,1,0,${bob.id}`,
      `${alice.username},2.0000,2,0,${alice.id}`,
    ]);

    const byModel = rows((await download(admin.session, `by=model&${range}`)).data.raw);
    expect(byModel).toEqual([
      "model,platform,amount_usd,runs,unpriced_runs",
      "kwaivgi/kling-v3,higgsfield,4.0000,1,0",
      "google/nano-banana,replicate,2.0000,2,0",
    ]);

    const entries = rows((await download(admin.session, `by=entries&${range}`)).data.raw);
    expect(entries[0]).toBe(
      "incurred_at,project,user,platform,model,amount_usd,priced,generation_id,project_id,user_id",
    );
    // Newest first
    expect(entries.slice(1).map((line) => line.split(",")[0])).toEqual([
      "2026-11-04T06:00:00.000Z",
      "2026-11-03T06:00:00.000Z",
      "2026-11-02T06:00:00.000Z",
    ]);
  });

  it("puts everything together: each project by platform, model and user, with totals", async () => {
    const response = await download(admin.session, `by=breakdown&user=${bob.id}`);
    expect(response.headers.get("content-disposition")).toContain("naar-studio-spend-breakdown-all-time.csv");
    expect(rows(response.data.raw)).toEqual([
      "project,platform,model,user,runs,unpriced_runs,amount_usd",
      `Alpha,Higgsfield,kwaivgi/kling-v3,${bob.username},1,0,4.0000`,
      "Alpha total,,,,1,0,4.0000",
      `"'=HYPERLINK(""x"")",Higgsfield,kwaivgi/kling-v3,${bob.username},1,1,0.0000`,
      `"'=HYPERLINK(""x"") total",,,,1,1,0.0000`,
      "Grand total,,,,2,1,4.0000",
    ]);

    // Several platforms, models and users under one project
    const alpha = rows((await download(admin.session, `by=breakdown&project=${projectA}`)).data.raw);
    expect(alpha.slice(1)).toEqual([
      `Alpha,Higgsfield,kwaivgi/kling-v3,${bob.username},1,0,4.0000`,
      `Alpha,Replicate,google/nano-banana,${alice.username},2,0,2.0000`,
      "Alpha total,,,,3,0,6.0000",
      "Grand total,,,,3,0,6.0000",
    ]);

    // Nothing matched: just the header
    expect(rows((await download(admin.session, "by=breakdown&project=nope")).data.raw)).toHaveLength(1);
  });

  it("marks unpriced runs and leaves their amount empty", async () => {
    const entries = rows((await download(admin.session, `by=entries&project=${projectB}&user=${bob.id}`)).data.raw);
    expect(entries).toHaveLength(2);
    expect(entries[1]).toContain(",kwaivgi/kling-v3,,no,");
    expect(entries[1]).toContain(`"'=HYPERLINK(""x"")"`);

    const byProject = rows((await download(admin.session, `by=project&user=${bob.id}`)).data.raw);
    expect(byProject).toContain(`"'=HYPERLINK(""x"")",0.0000,1,1,${projectB}`);
  });

  it("is for admins only, and checks what it's asked for", async () => {
    expect((await download(alice.session, "by=project")).status).toBe(403);
    expect((await api("/api/expenses/export?by=project")).status).toBe(401);
    expect((await download(admin.session, "by=everything")).status).toBe(400);
    expect((await download(admin.session, "")).status).toBe(400);
  });

  it("keeps the file name safe whatever label it's given", async () => {
    const response = await download(admin.session, `by=model&project=${projectA}&label=${encodeURIComponent('../"x"\r\n')}`);
    expect(response.headers.get("content-disposition")).toBe('attachment; filename="naar-studio-spend-by-model-x.csv"');

    const unnamed = await download(admin.session, `by=model&project=${projectA}`);
    expect(unnamed.headers.get("content-disposition")).toContain("by-model-all-time.csv");
  });
});
