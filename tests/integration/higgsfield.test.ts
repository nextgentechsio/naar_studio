import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  api,
  baseUrl,
  closeDb,
  createProject,
  createUser,
  db,
  loginRoot,
  replicateRequests,
  replicateUrl,
  type Session,
  pollPrediction,
} from "./helpers";
import { FAKE_OUTPUT_MP4 } from "./fake-replicate";

// --------------------------------------------------
// Higgsfield runs against the fake API under /hf: the
// model list and settings, start, poll to a result, save
// it, bill it, and every way a run can end badly.
// --------------------------------------------------

const SEEDANCE = "bytedance/seedance-2.5/text-to-video";
const SEEDANCE_EDIT = "bytedance/seedance-2.5/video-edit";
const SOUL = "higgsfield-ai/soul/v2/image-to-image";

let alice: Awaited<ReturnType<typeof createUser>>;
let bob: Awaited<ReturnType<typeof createUser>>;
let project: { id: string; name: string };

beforeAll(async () => {
  const root = await loginRoot();
  alice = await createUser(root, "user");
  bob = await createUser(root, "user");
  project = await createProject(root);
});

afterAll(closeDb);

const VALID = {
  prompt: "A cinematic scene at sunset",
  duration: 5,
  resolution: "720p",
  aspect_ratio: "16:9",
  generate_audio: true,
};

const start = (
  session: Session | null,
  inputs: Record<string, unknown> = VALID,
  projectName = project.name,
  model = SEEDANCE
) => api("/api/higgsfield/generate", { session, json: { project: projectName, model, inputs } });

const setRequest = (id: string, patch: Record<string, unknown>) =>
  fetch(`${replicateUrl}/__control/hf/${encodeURIComponent(id)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });

const poll = (session: Session, id: string) => pollPrediction(session, id);

async function startRun(inputs = VALID) {
  const { status, data } = await start(alice.session, inputs);
  expect(status).toBe(200);
  return (data.tracking as { predictionId: string }).predictionId;
}

describe("higgsfield", () => {
  it("reports whether it's set up, to signed-in users only", async () => {
    expect((await api("/api/higgsfield/generate", { session: alice.session })).data).toEqual({ enabled: true });
    expect((await api("/api/higgsfield/generate")).status).toBe(401);
    expect((await start(null)).status).toBe(401);
  });

  it("lists every model, and each one's form settings", async () => {
    const list = await api("/api/higgsfield/models", { session: alice.session });
    expect(list.data.enabled).toBe(true);
    expect(list.data.models).toEqual([
      expect.objectContaining({ id: SEEDANCE, output: "video", category: "text-to-video", task: "Text to video" }),
      expect.objectContaining({ id: "bytedance/seedance-2.5/reference-to-video", output: "video", category: "image-to-video", task: "Reference to video" }),
      expect.objectContaining({ id: SEEDANCE_EDIT, output: "video", category: "video-to-video", task: "Video edit" }),
      expect.objectContaining({ id: "alibaba/happy-wan/reference-to-video", output: "video", task: "Reference to video" }),
      expect.objectContaining({ id: SOUL, output: "image", category: "image-edit", task: "Image to image" }),
    ]);
    expect((await api("/api/higgsfield/models")).status).toBe(401);

    const soul = await api(`/api/higgsfield/models/schema?model=${encodeURIComponent(SOUL)}`, { session: alice.session });
    // Same shape as a Replicate model's settings; nested
    // settings left out; nullable types unwrapped
    const soulSchema = soul.data.inputSchema as Record<string, unknown>;
    expect(Object.keys(soulSchema)).toEqual(["prompt", "image_urls", "seed"]);
    expect(soulSchema.image_urls).toMatchObject({ type: "array", format: "uri" });
    expect(soulSchema.seed).toMatchObject({ type: "integer" });

    const seedance = await api(`/api/higgsfield/models/schema?model=${encodeURIComponent(SEEDANCE)}`, { session: alice.session });
    expect((seedance.data.inputSchema as Record<string, unknown>).resolution).toMatchObject({ enum: ["480p", "720p", "1080p"], default: "720p" });

    expect((await api("/api/higgsfield/models/schema?model=nope/nope", { session: alice.session })).status).toBe(404);
  });

  it("refuses bad input before calling Higgsfield", async () => {
    const before = (await replicateRequests()).filter((r) => r.path.startsWith("/hf/") && r.method === "POST").length;

    expect((await start(alice.session, { ...VALID, prompt: "  " })).status).toBe(400);
    expect((await start(alice.session, VALID, "No such project")).status).toBe(400);
    expect((await start(alice.session, VALID, project.name, "nope/nope")).status).toBe(400);
    // Soul needs an image
    const noImage = await start(alice.session, { prompt: "x", image_urls: [] }, project.name, SOUL);
    expect(noImage.status).toBe(400);
    expect(noImage.data.error).toMatch(/image urls/);

    const after = (await replicateRequests()).filter((r) => r.path.startsWith("/hf/") && r.method === "POST").length;
    expect(after).toBe(before);
  });

  it("runs to a saved video, billed by its measured size", async () => {
    // Settings the model doesn't have are dropped
    const { data } = await start(alice.session, { ...VALID, sneaky: "x", multi_prompt: "[]" });
    const id = (data.tracking as { predictionId: string }).predictionId;
    // Before the run: a 16:9 720p 5s video
    // (1280 × 720 × 5 × 24 / 1024 = 108,000 tokens × $0.0214 / 1000)
    expect(data.costUsd).toBe(2.3112);

    // Sent exactly the model's inputs, to the model's path
    const sent = (await replicateRequests()).filter((r) => r.path === "/hf/bytedance/seedance-2.5/text-to-video").at(-1);
    expect(sent?.body).toEqual(VALID);

    expect((await poll(alice.session, id)).data.status).toBe("starting");

    await setRequest(id, { status: "in_progress" });
    expect((await poll(alice.session, id)).data.status).toBe("processing");

    await setRequest(id, { status: "completed", video: { url: `${replicateUrl}/__control/output.mp4` } });

    // Shown the moment Higgsfield is done, from its link;
    // our copy and the exact cost follow in the background
    const first = await api(`/api/predictions/${encodeURIComponent(id)}`, { session: alice.session });
    expect(first.data).toMatchObject({
      status: "succeeded",
      finalizing: true,
      output: `${replicateUrl}/__control/output.mp4`,
    });

    const done = await poll(alice.session, id);
    expect(done.data.status).toBe("succeeded");
    expect(done.data.finalizing).toBeUndefined();
    // What Higgsfield bills: the video came out 720 × 960
    // (720 × 960 × 5 × 24 / 1024 = 81,000 tokens)
    expect(done.data.costUsd).toBe(1.7334);
    // Our saved copy, not Higgsfield's link
    expect(done.data.output).toBe(`/api/generations/${id}/output`);

    const saved = await fetch(new URL(done.data.output as string, baseUrl), {
      headers: { cookie: alice.session.cookie },
    });
    expect(saved.headers.get("content-type")).toContain("video/mp4");
    expect(Buffer.from(await saved.arrayBuffer()).equals(FAKE_OUTPUT_MP4)).toBe(true);

    const expense = await (await db()).collection("expenses").findOne({ _id: id as never });
    expect(expense).toMatchObject({ provider: "higgsfield", amountUsd: 1.7334, model: "bytedance/seedance-2.5/text-to-video" });

    const history = await api("/api/generations?options=0", { session: alice.session });
    const row = (history.data.generations as { id: string; provider: string; status: string }[]).find((item) => item.id === id);
    expect(row).toMatchObject({ provider: "higgsfield", status: "succeeded" });

    // Someone else's run reads as not found
    expect((await poll(bob.session, id)).status).toBe(404);
  });

  it("bills input videos too, at the video-input rate", async () => {
    const { status, data } = await start(
      alice.session,
      { prompt: "make it night", video_url: `${replicateUrl}/__control/input.mp4`, resolution: "720p" },
      project.name,
      SEEDANCE_EDIT
    );
    expect(status).toBe(200);
    // No length to go by before the run
    expect(data.costUsd).toBeNull();

    const id = (data.tracking as { predictionId: string }).predictionId;
    await setRequest(id, { status: "completed", video: { url: `${replicateUrl}/__control/output.mp4` } });

    // 720 × 960 × (4s input + 5s output) × 24 / 1024
    // = 145,800 tokens × $0.0214 × 0.6 / 1000
    const done = await poll(alice.session, id);
    expect(done.data.costUsd).toBe(1.8721);
  });

  it("refuses an input video Seedance wouldn't accept, before starting", async () => {
    const before = (await replicateRequests()).filter((r) => r.path === `/hf/${SEEDANCE_EDIT}`).length;

    const { status, data } = await start(
      alice.session,
      { prompt: "make it night", video_url: `${replicateUrl}/__control/small.mp4`, resolution: "480p" },
      project.name,
      SEEDANCE_EDIT
    );
    expect(status).toBe(400);
    expect(String(data.error)).toMatch(/480×848/);
    expect(String(data.error)).toMatch(/resizes it to 482×850/);

    // Nothing was sent to Higgsfield
    const after = (await replicateRequests()).filter((r) => r.path === `/hf/${SEEDANCE_EDIT}`).length;
    expect(after).toBe(before);
  });

  it("refuses an input video under 4 seconds, before starting", async () => {
    const before = (await replicateRequests()).filter((r) => r.path === `/hf/${SEEDANCE_EDIT}`).length;

    const { status, data } = await start(
      alice.session,
      { prompt: "make it night", video_url: `${replicateUrl}/__control/short.mp4`, resolution: "480p" },
      project.name,
      SEEDANCE_EDIT
    );
    expect(status).toBe(400);
    expect(String(data.error)).toMatch(/3\.9 seconds long; this model needs 4 to 30 seconds/);

    const after = (await replicateRequests()).filter((r) => r.path === `/hf/${SEEDANCE_EDIT}`).length;
    expect(after).toBe(before);
  });

  it("refuses a reference image too small for Wan, naming it, before starting", async () => {
    const WAN = "alibaba/happy-wan/reference-to-video";
    const picture = (w: number, h: number) => `${replicateUrl}/__control/picture.png?w=${w}&h=${h}`;
    const sent = async () => (await replicateRequests()).filter((r) => r.path === `/hf/${WAN}`).length;
    const run = (image_urls: string[]) => start(alice.session, { prompt: "open the box", image_urls }, project.name, WAN);

    const before = await sent();
    const { status, data } = await run([picture(1200, 800), picture(244, 215)]);
    expect(status).toBe(400);
    expect(data.error).toBe(
      "Image 2 is 244×215 pixels: too small for this model, which needs at least 240 on each side. Use a larger version of it."
    );
    expect(await sent()).toBe(before);

    // Large enough, or not ours to measure: started
    expect((await run([picture(240, 240)])).status).toBe(200);
    expect((await run(["https://example.com/tiny.png"])).status).toBe(200);
  });

  it("records Higgsfield's quote for models it prices per run", async () => {
    const image = "https://example.com/cat.png";
    const { status, data } = await start(
      alice.session,
      { prompt: "a cat", image_urls: [image], seed: "42", multi_prompt: [{ prompt: "x" }] },
      project.name,
      SOUL
    );
    expect(status).toBe(200);
    // Higgsfield's quote, asked for with exactly these inputs
    expect(data.costUsd).toBe(0.004);
    const quoted = (await replicateRequests()).filter((r) => r.path === `/hf/estimate/${SOUL}`).at(-1);
    expect(quoted?.body).toEqual({ prompt: "a cat", image_urls: [image], seed: 42 });

    const sent = (await replicateRequests()).filter((r) => r.path === `/hf/${SOUL}`).at(-1);
    expect(sent?.body).toEqual({ prompt: "a cat", image_urls: [image], seed: 42 });

    const id = (data.tracking as { predictionId: string }).predictionId;
    await setRequest(id, {
      status: "completed",
      images: [{ url: `${replicateUrl}/__control/output.png` }, { url: `${replicateUrl}/__control/output.png?2` }],
    });

    const done = await poll(alice.session, id);
    expect(done.data.status).toBe("succeeded");
    expect(done.data.output).toBe(`/api/generations/${id}/output`);
    expect(done.data.costUsd).toBe(0.004);

    const expense = await (await db()).collection("expenses").findOne({ _id: id as never });
    expect(expense).toMatchObject({ provider: "higgsfield", amountUsd: 0.004, model: SOUL });

    const generation = await (await db()).collection("generations").findOne({ _id: id as never });
    expect(generation).toMatchObject({ inputImage: image, outputContentType: "image/png", quotedCostUsd: 0.004 });
  });

  it("records a run Higgsfield can't quote as unpriced, not $0", async () => {
    const { data } = await start(
      alice.session,
      { prompt: "noquote cat", image_urls: ["https://example.com/cat.png"] },
      project.name,
      SOUL
    );
    expect(data.costUsd).toBeNull();

    const id = (data.tracking as { predictionId: string }).predictionId;
    await setRequest(id, { status: "completed", images: [{ url: `${replicateUrl}/__control/output.png` }] });

    expect((await poll(alice.session, id)).data.costUsd).toBeNull();
    const expense = await (await db()).collection("expenses").findOne({ _id: id as never });
    expect(expense).toMatchObject({ amountUsd: null });
  });

  it("prices a run before it starts", async () => {
    const quote = (model: string, inputs: Record<string, unknown>, session: Session | null = alice.session) =>
      api("/api/higgsfield/estimate", { session, json: { model, inputs } });

    // Quoted, with stand-ins for what isn't filled in yet
    // (the image still to upload)
    const soul = await quote(SOUL, { prompt: "" });
    expect(soul.data).toEqual({ kind: "quoted", costUsd: 0.004 });
    const asked = (await replicateRequests()).filter((r) => r.path === `/hf/estimate/${SOUL}`).at(-1);
    expect(asked?.body).toEqual({ prompt: "x", image_urls: ["https://example.com/placeholder.png"] });

    // Metered: the 16:9 figure
    expect((await quote(SEEDANCE, { ...VALID, resolution: "480p", duration: 4 })).data).toEqual({ kind: "metered", costUsd: 0.8224 });

    expect((await quote("nope/nope", {})).status).toBe(404);
    expect((await quote(SOUL, {}, null)).status).toBe(401);
  });

  it("reports moderation, failures and cancels without billing them", async () => {
    const cases: [Record<string, unknown>, string, RegExp | null][] = [
      [{ status: "nsfw" }, "failed", /moderation/i],
      [{ status: "failed", error: "Your credit balance is too low to complete this request." }, "failed", /credit balance/],
      [{ status: "completed" }, "failed", /without a result/],
      [{ status: "canceled" }, "canceled", null],
    ];

    for (const [patch, status, message] of cases) {
      const id = await startRun();
      await setRequest(id, patch);

      const { data } = await poll(alice.session, id);
      expect(data.status, JSON.stringify(patch)).toBe(status);
      if (message) expect(data.error).toMatch(message);
      expect(data.costUsd).toBeNull();

      expect(await (await db()).collection("expenses").findOne({ _id: id as never })).toBeNull();
    }
  });

  it("explains rejected starts", async () => {
    const noCredits = await start(alice.session, { ...VALID, prompt: "nocredits please" });
    expect(noCredits.status).toBe(402);
    expect(noCredits.data.error).toMatch(/credits/);

    const rejected = await start(alice.session, { ...VALID, prompt: "reject this" });
    expect(rejected.status).toBe(422);
  });
});

describe("higgsfield uploads", () => {
  it("hands out a link to upload straight to Higgsfield's storage", async () => {
    const info = await api("/api/higgsfield/upload", { session: alice.session });
    expect(info.data).toMatchObject({ enabled: true, contentTypes: expect.arrayContaining(["video/mp4", "image/png"]) });

    const link = await api("/api/higgsfield/upload", { session: alice.session, json: { contentType: "image/png" } });
    expect(link.status).toBe(200);
    const { uploadUrl, uploadHeaders, publicUrl } = link.data as {
      uploadUrl: string;
      uploadHeaders: Record<string, string>;
      publicUrl: string;
    };
    // Higgsfield's signed headers are passed on as given
    expect(uploadHeaders).toEqual({ "Content-Type": "image/png", "x-amz-tagging": "retention=temporary" });

    // The browser sends the file there, then the run uses
    // the public link
    const bytes = Buffer.from("fake-png-bytes");
    expect((await fetch(uploadUrl, { method: "PUT", headers: uploadHeaders, body: bytes })).status).toBe(200);
    const stored = await fetch(publicUrl);
    expect(stored.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await stored.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it("only for types Higgsfield stores, and signed-in users", async () => {
    for (const contentType of ["video/quicktime", "audio/mpeg", "text/html", ""]) {
      const refused = await api("/api/higgsfield/upload", { session: alice.session, json: { contentType } });
      expect(refused.status, contentType).toBe(400);
    }
    expect((await api("/api/higgsfield/upload", { json: { contentType: "image/png" } })).status).toBe(401);
  });
});
