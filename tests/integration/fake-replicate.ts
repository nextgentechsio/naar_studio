import http from "http";
import type { AddressInfo } from "net";
import zlib from "zlib";

// --------------------------------------------------
// FAKE REPLICATE API
//
// Just enough of api.replicate.com for the app: models
// (with an input schema), predictions, cancel, files and
// search. Also a minimal Vercel Blob API (uploads,
// multipart, list, delete) that serves stored files. Tests steer it through /__control endpoints,
// e.g. "this prediction has now succeeded".
//
// Special model names: */missing → 404, */reject → 422,
// */badtoken → 401 (our token rejected).
//
// A fake Higgsfield API lives under /hf (requests and
// their status, steered via /__control/hf/<id>). Prompts
// containing "nocredits" get a 403, "reject" a 422.
// --------------------------------------------------

type Prediction = Record<string, unknown> & { id: string; status: string };

const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082",
  "hex"
);

// Topaz Video Upscale's real inputs (upscaling a draft)
const TOPAZ_VIDEO_SCHEMA = {
  components: {
    schemas: {
      Input: {
        required: ["video"],
        properties: {
          video: { type: "string", format: "uri", "x-order": 0 },
          target_resolution: { allOf: [{ $ref: "#/components/schemas/target_resolution" }], default: "1080p", "x-order": 1 },
          target_fps: { type: "integer", default: 30, minimum: 15, maximum: 60, "x-order": 2 },
        },
      },
      target_resolution: { type: "string", enum: ["720p", "1080p", "4k"] },
    },
  },
};

const SCHEMA = {
  components: {
    schemas: {
      Input: {
        required: ["prompt"],
        properties: {
          prompt: { type: "string" },
          image: { type: "string", format: "uri" },
          image_input: { type: "array", items: { type: "string" } },
          seed: { type: "integer" },
          resolution: { type: "string" },
          duration: { type: "integer" },
        },
      },
    },
  },
};

export const FAKE_HF_CREDENTIALS = "fake-id:fake-secret";
export const FAKE_ELEVENLABS_KEY = "fake-elevenlabs-key";
// Catalogue's direct providers (never the real, billable APIs)
export const FAKE_GOOGLE_KEY = "fake-google-key";
export const FAKE_OPENAI_KEY = "fake-openai-key";
// What the fakes report using (priced by lib/catalogue/direct.ts)
// What `interactions` reports (the shape of a real
// response, 2026-11-05)
export const FAKE_INTERACTIONS_USAGE = {
  total_input_tokens: 4000,
  total_output_tokens: 1780,
  output_tokens_by_modality: [{ modality: "image", tokens: 1680 }],
  total_thought_tokens: 900,
};

export const FAKE_GOOGLE_USAGE = {
  promptTokenCount: 4000,
  candidatesTokenCount: 1780,
  thoughtsTokenCount: 900,
  candidatesTokensDetails: [
    { modality: "IMAGE", tokenCount: 1680 },
    { modality: "TEXT", tokenCount: 100 },
  ],
};
export const FAKE_OPENAI_USAGE = {
  input_tokens: 3000,
  input_tokens_details: { text_tokens: 1500, image_tokens: 1500 },
  output_tokens: 1317,
};

// 128 kbps MP3: 16,000 bytes a second (what the app asks
// ElevenLabs for, and prices audio by)
const MP3_BYTES_PER_SECOND = 16_000;
const fakeMp3 = (seconds: number) => {
  const bytes = Buffer.alloc(Math.round(seconds * MP3_BYTES_PER_SECOND));
  bytes.write("ID3", 0, "latin1");
  return bytes;
};

// A few of Higgsfield's models, with real-shaped schemas
const HF_MODELS = [
  {
    slug: "bytedance/seedance-2.5/text-to-video",
    title: "Seedance 2.5",
    description: "Text to video",
    operation_type: ["text2video"],
    output_type: "video",
    base_credits: "0.0000",
    is_workflow: false,
    input_schema: {
      type: "object",
      required: ["prompt"],
      properties: {
        prompt: { type: "string", minLength: 1 },
        duration: { type: "integer", default: 5, minimum: 4, maximum: 30 },
        resolution: { type: "string", enum: ["480p", "720p", "1080p"], default: "720p" },
        aspect_ratio: { type: "string", enum: ["16:9", "9:16"], default: "16:9" },
        generate_audio: { type: "boolean", default: true },
      },
      additionalProperties: false,
    },
  },
  {
    slug: "bytedance/seedance-2.5/reference-to-video",
    title: "Seedance 2.5",
    description: "Reference to video",
    operation_type: ["image2video", "video2video"],
    output_type: "video",
    base_credits: "0.0000",
    is_workflow: false,
    input_schema: {
      type: "object",
      required: ["prompt"],
      properties: {
        prompt: { type: "string", minLength: 1 },
        duration: { type: "integer", default: 5, minimum: 4, maximum: 30 },
        audio_urls: { type: "array", items: { type: "string", format: "uri" } },
        image_urls: { type: "array", items: { type: "string", format: "uri" } },
        resolution: { type: "string", enum: ["480p", "720p", "1080p"], default: "720p" },
        video_urls: { type: "array", items: { type: "string", format: "uri" } },
        aspect_ratio: { type: "string", enum: ["16:9", "9:16"], default: "16:9" },
      },
      additionalProperties: false,
    },
  },
  {
    slug: "bytedance/seedance-2.5/video-edit",
    title: "Seedance 2.5",
    description: "Video edit",
    operation_type: ["video2video"],
    output_type: "video",
    base_credits: "0.0000",
    is_workflow: false,
    input_schema: {
      type: "object",
      required: ["prompt", "video_url"],
      properties: {
        prompt: { type: "string", minLength: 1 },
        video_url: { type: "string", format: "uri" },
        audio_urls: { type: "array", items: { type: "string", format: "uri" } },
        image_urls: { type: "array", items: { type: "string", format: "uri" } },
        video_urls: { type: "array", items: { type: "string", format: "uri" } },
        resolution: { type: "string", enum: ["480p", "720p", "1080p"], default: "720p" },
      },
      additionalProperties: false,
    },
  },
  {
    slug: "alibaba/happy-wan/reference-to-video",
    title: "Happy Wan",
    description: "Reference to video",
    operation_type: ["video2video"],
    output_type: "video",
    base_credits: "0.0000",
    is_workflow: false,
    input_schema: {
      type: "object",
      required: ["prompt"],
      properties: {
        prompt: { type: "string", minLength: 1 },
        image_urls: { type: "array", items: { type: "string", format: "uri" } },
        duration: { type: "integer", default: 5 },
        resolution: { type: "string", enum: ["720p", "1080p"], default: "720p" },
      },
      additionalProperties: false,
    },
  },
  {
    slug: "higgsfield-ai/soul/v2/image-to-image",
    title: "Soul 2",
    description: "Image to image",
    operation_type: ["image_edit", "text2image"],
    output_type: "image",
    base_credits: "0.0000",
    is_workflow: false,
    input_schema: {
      type: "object",
      required: ["prompt", "image_urls"],
      properties: {
        prompt: { type: "string" },
        image_urls: { type: "array", items: { type: "string", format: "uri" } },
        seed: { type: ["integer", "null"] },
        // Nested: not shown in the form, never sent
        multi_prompt: { type: "array", items: { type: "object" } },
      },
    },
  },
];

// Format: vercel_blob_rw_<storeId>_<secret>
export const FAKE_BLOB_TOKEN = "vercel_blob_rw_teststore_secret123";
export const FAKE_GRAPH_SECRET = "fake-graph-secret";

// A w × h RGB PNG: a diagonal gradient from hue to hue+60
function gradientPng(w: number, h: number, hue: number): Buffer {
  const rgb = (deg: number, light: number) => {
    const c = (1 - Math.abs(2 * light - 1)) * 0.7;
    const x = c * (1 - Math.abs(((deg / 60) % 2) - 1));
    const m = light - c / 2;
    const [r, g, b] = deg < 60 ? [c, x, 0] : deg < 120 ? [x, c, 0] : deg < 180 ? [0, c, x] : deg < 240 ? [0, x, c] : deg < 300 ? [x, 0, c] : [c, 0, x];
    return [r, g, b].map((v) => Math.round((v + m) * 255));
  };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const t = (x / w + y / h) / 2;
      const [r, g, b] = rgb((hue + t * 60) % 360, 0.35 + t * 0.3);
      raw.set([r, g, b], y * (w * 3 + 1) + 1 + x * 3);
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(w, 0);
  header.writeUInt32BE(h, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// Fake Figma (never the real API): a token, and a FigJam
// file with one of each kind of thing a board can hold
export const FAKE_FIGMA_TOKEN = "figd_fake_test_token";
export const FAKE_FIGMA_FILE_KEY = "FakeFigJamFile0001";
export const FAKE_FIGMA_LIMITED_KEY = "LimitedFigJam00001";
export const FAKE_FIGMA_RENDER_LIMITED_KEY = "RenderLimited00001";
const at = (x: number, y: number, width = 200, height = 200) => ({ absoluteBoundingBox: { x, y, width, height } });
export const FAKE_FIGMA_FILE = {
  name: "TMBC x IPL AD",
  editorType: "figjam",
  document: {
    id: "0:0",
    type: "DOCUMENT",
    children: [
      {
        id: "0:1",
        type: "CANVAS",
        name: "Page 1",
        children: [
          {
            id: "1:1",
            type: "SECTION",
            name: "Ideas",
            ...at(100, 100, 900, 600),
            children: [
              { id: "1:2", type: "STICKY", characters: "Introduce stats", fills: [{ type: "SOLID", color: { r: 1, g: 0.78, b: 0.55, a: 1 } }], ...at(150, 150) },
              { id: "1:3", type: "SHAPE_WITH_TEXT", shapeType: "ELLIPSE", characters: "Decide", ...at(500, 150) },
            ],
          },
          { id: "2:1", type: "CONNECTOR", connectorStart: { endpointNodeId: "1:2" }, connectorEnd: { endpointNodeId: "1:3" }, ...at(350, 250, 150, 10) },
          { id: "2:2", type: "TEXT", characters: "How might we improve user profiles?", style: { fontSize: 40 }, ...at(100, 0, 900, 50) },
          { id: "2:3", type: "RECTANGLE", name: "Hero shot", fills: [{ type: "IMAGE", imageRef: "ref-hero" }], ...at(1100, 100, 640, 360) },
          { id: "2:4", type: "STAMP", name: "thumbs up", ...at(900, 600, 60, 60) },
        ],
      },
    ],
  },
};

// A minimal MP4: ftyp, mdat, then moov (mvhd and one
// video track's tkhd), enough for the app to read the
// video's size and length
function fakeMp4(width: number, height: number, seconds: number): Buffer {
  const box = (type: string, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    const head = Buffer.alloc(8);
    head.writeUInt32BE(8 + body.length);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, body]);
  };
  const timescale = 1000;

  const mvhd = Buffer.alloc(100);
  mvhd.writeUInt32BE(timescale, 12);
  mvhd.writeUInt32BE(seconds * timescale, 16);

  const tkhd = Buffer.alloc(84);
  tkhd.writeUInt32BE(seconds * timescale, 20);
  tkhd.writeUInt32BE(width * 65536, 76);
  tkhd.writeUInt32BE(height * 65536, 80);

  return Buffer.concat([
    box("ftyp", Buffer.from("isom0000", "latin1")),
    box("mdat", Buffer.alloc(1024)),
    box("moov", box("mvhd", mvhd), box("trak", box("tkhd", tkhd))),
  ]);
}

// What /__control/output.mp4 serves (a 720×960, 5s video)
export const FAKE_OUTPUT_MP4 = fakeMp4(720, 960, 5);
// What /__control/input.mp4 serves (a 4s input video,
// the shortest Seedance accepts)
const FAKE_INPUT_MP4 = fakeMp4(1280, 720, 4);
// /__control/small.mp4: a phone clip just under Seedance's
// minimum frame size (407,040 of 409,600 pixels)
const FAKE_SMALL_MP4 = fakeMp4(480, 848, 9);
// /__control/short.mp4: right size, but under 4 seconds
const FAKE_SHORT_MP4 = fakeMp4(482, 850, 3.9);

// Bytes, honouring a "Range: bytes=a-b" header
function serveBytes(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  bytes: Buffer,
  headers: Record<string, string> = {}
) {
  const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ""));
  if (range) {
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
    res.writeHead(206, {
      ...headers,
      "content-range": `bytes ${start}-${end}/${bytes.length}`,
      "content-length": String(end - start + 1),
    });
    return res.end(bytes.subarray(start, end + 1));
  }

  res.writeHead(200, { ...headers, "content-length": String(bytes.length) });
  return res.end(bytes);
}

export async function startFakeReplicate() {
  const predictions = new Map<string, Prediction>();
  const hfRequests = new Map<string, Record<string, unknown>>();
  // Files uploaded through presigned links
  const hfStore = new Map<string, { bytes: Buffer; type: string }>();
  const requests: { method: string; path: string; body: unknown; bytes: number }[] = [];
  let counter = 0;
  let blobs: { url: string; pathname: string; size: number; uploadedAt: string; contentType?: string }[] = [];
  // Google / OpenAI calls: an optional delay, and the most
  // in flight at once (Catalogue's queue limits)
  const direct = { delayMs: 0, inFlight: 0, max: 0 };
  const directCall = async () => {
    if (!direct.delayMs) return;
    direct.inFlight++;
    direct.max = Math.max(direct.max, direct.inFlight);
    await new Promise((resolve) => setTimeout(resolve, direct.delayMs));
    direct.inFlight--;
  };
  const blobRequests: { method: string; path: string; body: unknown }[] = [];
  // Emails "sent" through the fake Microsoft Graph
  const mail: { from: string; to: string[]; subject: string; html: string }[] = [];
  // Stored bytes, served at /blobfiles/<pathname>
  const blobBytes = new Map<string, Buffer>();
  // Multipart upload id → parts received so far
  const multipart = new Map<string, Map<number, Buffer>>();

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    const path = url.pathname;
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks);

    let body: unknown = null;
    if (req.headers["content-type"]?.includes("application/json")) {
      try {
        body = JSON.parse(raw.toString() || "null");
      } catch {
        body = null;
      }
    }

    const send = (status: number, data: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(data));
    };

    // ---------- fake Microsoft sign-in and Graph (email) ----------

    if (path.startsWith("/mslogin/") && path.endsWith("/oauth2/v2.0/token") && req.method === "POST") {
      const form = new URLSearchParams(raw.toString());
      if (form.get("client_secret") !== FAKE_GRAPH_SECRET) return send(401, { error: "invalid_client" });
      return send(200, { token_type: "Bearer", expires_in: 3599, access_token: "fake-graph-token" });
    }

    const sendMailPath = path.match(/^\/graph\/users\/([^/]+)\/sendMail$/);
    if (sendMailPath && req.method === "POST") {
      if (req.headers.authorization !== "Bearer fake-graph-token") return send(401, { error: { code: "InvalidAuthenticationToken" } });
      const message = (body as { message?: { subject?: string; body?: { content?: string }; toRecipients?: { emailAddress: { address: string } }[] } })?.message;
      mail.push({
        from: decodeURIComponent(sendMailPath[1]),
        to: (message?.toRecipients ?? []).map((r) => r.emailAddress.address),
        subject: message?.subject ?? "",
        html: message?.body?.content ?? "",
      });
      res.writeHead(202);
      return res.end();
    }

    if (path === "/__control/mail") {
      if (req.method === "DELETE") mail.length = 0;
      return send(200, mail);
    }

    // ---------- fake Figma REST API (/figma) ----------
    // One FigJam file (FAKE_FIGMA_FILE_KEY) the token can
    // open; any other key answers as Figma does for a file
    // the account can't see

    if (path.startsWith("/figma/")) {
      if (req.headers["x-figma-token"] !== FAKE_FIGMA_TOKEN) return send(403, { status: 403, err: "Invalid token" });
      const self = `http://${req.headers.host}`;
      // Over the account's monthly allowance (a View seat):
      // the whole file, or only the renders
      const limited = () => {
        res.writeHead(429, { "content-type": "application/json", "retry-after": "259200", "x-figma-rate-limit-type": "low" });
        return res.end(JSON.stringify({ status: 429, err: "Rate limit exceeded" }));
      };
      if (path.includes(FAKE_FIGMA_LIMITED_KEY)) return limited();
      if (path === `/figma/v1/images/${FAKE_FIGMA_RENDER_LIMITED_KEY}`) return limited();
      const file = path.match(/^\/figma\/v1\/files\/([^/]+)(\/images)?$/);
      if (file && file[1] !== FAKE_FIGMA_FILE_KEY && file[1] !== FAKE_FIGMA_RENDER_LIMITED_KEY) return send(404, { status: 404, err: "Not found" });
      if (file && file[2]) return send(200, { meta: { images: { "ref-hero": `${self}/__control/output.png` } } });
      if (file) return send(200, FAKE_FIGMA_FILE);
      const render = path.match(/^\/figma\/v1\/images\/([^/]+)$/);
      if (render && render[1] === FAKE_FIGMA_FILE_KEY) {
        const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean);
        return send(200, { err: null, images: Object.fromEntries(ids.map((id) => [id, `${self}/__control/output.png`])) });
      }
      return send(404, { status: 404, err: "Not found" });
    }

    // ---------- fake Vercel Blob API (/blob) ----------

    if (path === "/blob" || path.startsWith("/blob/")) {
      // The browser uploads here directly (another origin)
      res.setHeader("access-control-allow-origin", "*");
      res.setHeader("access-control-allow-headers", "*");
      res.setHeader("access-control-allow-methods", "GET, POST, PUT, DELETE");
      res.setHeader("access-control-expose-headers", "*");
      if (req.method === "OPTIONS") {
        res.writeHead(204);
        return res.end();
      }

      blobRequests.push({ method: req.method ?? "", path: path + url.search, body });

      const auth = req.headers.authorization ?? "";
      const serverToken = auth === `Bearer ${FAKE_BLOB_TOKEN}`;
      // Tokens the app signed for a browser upload
      const clientToken = auth.startsWith("Bearer vercel_blob_client_teststore_");

      if (!serverToken && !clientToken) {
        return send(403, { error: { code: "forbidden", message: "Bad token" } });
      }

      const pathname = url.searchParams.get("pathname") ?? "";
      const stored = (bytes: Buffer) => {
        const name = pathname.replace(/(\.[^.]+)?$/, `-rnd${++counter}$1`);
        const { port } = server.address() as AddressInfo;
        const blob = {
          url: `http://127.0.0.1:${port}/blobfiles/${name}`,
          pathname: name,
          size: bytes.length,
          uploadedAt: new Date().toISOString(),
          contentType: String(req.headers["x-content-type"] ?? ""),
        };
        blobs.push(blob);
        blobBytes.set(name, bytes);
        return send(200, { ...blob, downloadUrl: blob.url, contentDisposition: "inline" });
      };

      // Single upload
      if (path === "/blob/" && req.method === "PUT") {
        return stored(raw);
      }

      // Multipart: create → upload parts → complete
      if (path === "/blob/mpu") {
        const action = req.headers["x-mpu-action"];
        const id = String(req.headers["x-mpu-upload-id"] ?? "");

        if (action === "create") {
          const uploadId = `mpu-${++counter}`;
          multipart.set(uploadId, new Map());
          return send(200, { key: `key-${uploadId}`, uploadId });
        }
        if (action === "upload" && multipart.has(id)) {
          multipart.get(id)!.set(Number(req.headers["x-mpu-part-number"]), raw);
          return send(200, { etag: `etag-${req.headers["x-mpu-part-number"]}` });
        }
        if (action === "complete" && multipart.has(id)) {
          const parts = [...multipart.get(id)!.entries()].sort(([a], [b]) => a - b);
          multipart.delete(id);
          return stored(Buffer.concat(parts.map(([, part]) => part)));
        }
      }

      if (!serverToken) {
        return send(403, { error: { code: "forbidden", message: "Client tokens can only upload" } });
      }

      // head(): one blob's details, by URL
      if ((path === "/blob" || path === "/blob/") && req.method === "GET" && url.searchParams.has("url")) {
        const blob = blobs.find((item) => item.url === url.searchParams.get("url"));
        if (!blob) return send(404, { error: { code: "not_found", message: "The requested blob does not exist" } });
        return send(200, { ...blob, downloadUrl: blob.url, contentDisposition: "inline", cacheControl: "public" });
      }

      if (path === "/blob" && req.method === "GET") {
        const prefix = url.searchParams.get("prefix") ?? "";
        return send(200, {
          blobs: blobs.filter((blob) => blob.pathname.startsWith(prefix)),
          hasMore: false,
        });
      }

      if (path === "/blob/delete" && req.method === "POST") {
        const urls = (body as { urls?: string[] })?.urls ?? [];
        for (const blob of blobs) {
          if (urls.includes(blob.url)) blobBytes.delete(blob.pathname);
        }
        blobs = blobs.filter((blob) => !urls.includes(blob.url));
        return send(200, {});
      }

      return send(404, { error: { code: "not_found", message: "No fake" } });
    }

    // Public blob links (what a browser or the app fetches)
    if (path.startsWith("/blobfiles/") && (req.method === "GET" || req.method === "HEAD")) {
      // Like the real store (checked): browsers may fetch
      res.setHeader("access-control-allow-origin", "*");
      const name = decodeURIComponent(path.slice("/blobfiles/".length));
      const bytes = blobBytes.get(name);
      if (!bytes) return send(404, { error: "Not found" });
      // With the type it was stored with, like the real store
      const type = blobs.find((blob) => blob.pathname === name)?.contentType;

      return serveBytes(req, res, bytes, type ? { "content-type": type } : undefined);
    }

    // ---------- fake Higgsfield storage (/hfstore) ----------
    // No credentials: the presigned link is the permission

    if (path.startsWith("/hfstore/")) {
      res.setHeader("access-control-allow-origin", "*");
      res.setHeader("access-control-allow-headers", "content-type, x-amz-tagging");
      res.setHeader("access-control-allow-methods", "GET, PUT");
      const name = path.slice("/hfstore/".length);

      if (req.method === "OPTIONS") {
        res.writeHead(200);
        return res.end();
      }
      if (req.method === "PUT") {
        if (req.headers["x-amz-tagging"] !== "retention=temporary") {
          return send(403, { error: "Signed headers missing" });
        }
        hfStore.set(name, { bytes: raw, type: String(req.headers["content-type"] ?? "") });
        res.writeHead(200);
        return res.end();
      }
      const stored = hfStore.get(name);
      if (!stored) return send(404, { error: "Not found" });
      return serveBytes(req, res, stored.bytes, { "content-type": stored.type });
    }

    // ---------- fake Google AI (/google) ----------
    // generateContent: one image; "blockme" in the prompt
    // comes back blocked, with no image

    if (path.startsWith("/google/")) {
      requests.push({ method: req.method ?? "", path, body, bytes: raw.length });
      if (req.headers["x-goog-api-key"] !== FAKE_GOOGLE_KEY) {
        return send(403, { error: { code: 403, message: "API key not valid." } });
      }
      await directCall();
      if (/^\/google\/v1beta\/models\/[^/]+:generateContent$/.test(path) && req.method === "POST") {
        const parts = ((body as { contents?: { parts?: { text?: string }[] }[] })?.contents?.[0]?.parts ?? []);
        if (parts.some((part) => part.text?.includes("blockme"))) {
          return send(200, { candidates: [{ finishReason: "IMAGE_SAFETY" }], usageMetadata: { promptTokenCount: 4000 } });
        }
        return send(200, {
          candidates: [{ finishReason: "STOP", content: { parts: [{ inlineData: { mimeType: "image/png", data: PNG.toString("base64") } }] } }],
          usageMetadata: FAKE_GOOGLE_USAGE,
        });
      }
      // interactions (the original's nano_banana provider)
      if (path === "/google/v1beta/interactions" && req.method === "POST") {
        const input = (body as { input?: { type?: string; text?: string }[] })?.input ?? [];
        if (input.some((part) => part.text?.includes("blockme"))) {
          return send(200, { steps: [{ content: [{ type: "text", text: "I can't make that image." }] }] });
        }
        return send(200, {
          steps: [{ content: [{ type: "text", text: "Here it is" }, { type: "image", mime_type: "image/jpeg", data: PNG.toString("base64") }] }],
          usage: FAKE_INTERACTIONS_USAGE,
        });
      }
      return send(404, { error: { message: "No fake" } });
    }

    // ---------- fake OpenAI images (/openai) ----------

    if (path.startsWith("/openai/")) {
      // Multipart edits: note how many images came along
      const text = raw.toString("latin1");
      const imageParts = (text.match(/name="image(\[\])?"/g) ?? []).length;
      const quality = /name="quality"\r\n\r\n(\w+)/.exec(text)?.[1] ?? null;
      requests.push({ method: req.method ?? "", path, body: body ?? { imageParts, quality }, bytes: raw.length });
      if (req.headers.authorization !== `Bearer ${FAKE_OPENAI_KEY}`) {
        return send(401, { error: { message: "Incorrect API key provided" } });
      }
      await directCall();
      if ((path === "/openai/images/edits" || path === "/openai/images/generations") && req.method === "POST") {
        return send(200, { data: [{ b64_json: PNG.toString("base64") }], usage: FAKE_OPENAI_USAGE });
      }
      return send(404, { error: { message: "No fake" } });
    }

    // ---------- fake ElevenLabs API (/el) ----------
    // Answers with audio of a known length; "moderated" in
    // the text is refused, as ElevenLabs' moderation does

    if (path.startsWith("/el/")) {
      requests.push({ method: req.method ?? "", path: path + url.search, body, bytes: raw.length });

      if (req.headers["xi-api-key"] !== FAKE_ELEVENLABS_KEY) {
        return send(401, { detail: { status: "invalid_api_key", message: "Invalid API key" } });
      }

      if (path === "/el/v1/voices" && req.method === "GET") {
        return send(200, {
          voices: [
            {
              voice_id: "voice-rachel",
              name: "Rachel",
              category: "premade",
              labels: { gender: "female", accent: "american" },
              preview_url: "https://storage.example.com/voices/rachel.mp3",
            },
            { voice_id: "voice-adam", name: "Adam", category: "premade", labels: { gender: "male", accent: "british" } },
            { voice_id: "voice-mine", name: "My voice", category: "cloned", labels: {}, preview_url: null },
          ],
        });
      }

      const audio = (seconds: number) => {
        const bytes = fakeMp3(seconds);
        res.writeHead(200, { "content-type": "audio/mpeg", "content-length": String(bytes.length) });
        res.end(bytes);
      };
      const text = String((body as { text?: unknown; prompt?: unknown })?.text ?? (body as { prompt?: unknown })?.prompt ?? "");
      // Out of credits: ElevenLabs answers 401 with a reason
      if (/outofcredits/i.test(text)) {
        return send(401, {
          detail: { status: "quota_exceeded", message: "You have 21 credits remaining, while 40 credits are required for this request." },
        });
      }
      // The key's ID sent instead of the key: a 400, said
      // in words only
      if (/keyidonly/i.test(text)) {
        return send(400, {
          detail: {
            status: "invalid_request",
            message: "API key ID used as API key - only valid API keys can be used. API keys start with 'sk_' and are shown when the key is created or rotated.",
          },
        });
      }
      if (/moderated/i.test(text)) {
        return send(400, { detail: { status: "content_moderated", message: "This request was blocked by moderation." } });
      }
      // A long run, to cancel while it works
      if (/\bslow\b/i.test(text)) await new Promise((resolve) => setTimeout(resolve, 6000));

      if (path.startsWith("/el/v1/text-to-speech/") && req.method === "POST") return audio(2);
      if (path === "/el/v1/sound-generation" && req.method === "POST") {
        return audio(Number((body as { duration_seconds?: number })?.duration_seconds) || 5);
      }
      if (path === "/el/v1/music" && req.method === "POST") {
        return audio(Number((body as { music_length_ms?: number })?.music_length_ms) / 1000 || 30);
      }
      if (path.startsWith("/el/v1/voice-changer/") && req.method === "POST") {
        // Multipart: the recording must have been sent
        if (!raw.toString("latin1").includes('name="audio"')) return send(422, { detail: [{ msg: "audio is required" }] });
        return audio(3);
      }

      return send(404, { detail: "No fake" });
    }

    // ---------- fake Higgsfield API (/hf) ----------

    if (path.startsWith("/hf/")) {
      requests.push({ method: req.method ?? "", path, body, bytes: raw.length });

      if (req.headers.authorization !== `Key ${FAKE_HF_CREDENTIALS}`) {
        return send(401, { detail: "Invalid credentials" });
      }

      const hfStatus = path.match(/^\/hf\/requests\/([^/]+)\/(status|cancel)$/);
      if (hfStatus) {
        const id = decodeURIComponent(hfStatus[1]);
        const request = hfRequests.get(id);
        if (!request) return send(404, { detail: "Not found" });
        if (hfStatus[2] === "cancel" && req.method === "POST") {
          // Like Higgsfield: only while it waits in the queue
          if (request.status !== "queued") return send(400, { detail: "Only queued requests can be canceled" });
          request.status = "canceled";
        }
        return send(200, request);
      }

      // Billed usage: nothing reported (estimates stay)
      if (path === "/hf/models/usage" && req.method === "GET") {
        return send(200, { time_series: [], total: 0, page: 1, limit: 100 });
      }

      if (path === "/hf/models" && req.method === "GET") {
        return send(200, { total: HF_MODELS.length, items: HF_MODELS });
      }

      // Presigned uploads: stored under /hfstore, which
      // stands in for both S3 (PUT) and the CDN (GET)
      if (path === "/hf/files/generate-upload-url" && req.method === "POST") {
        const contentType = String((body as { content_type?: unknown })?.content_type ?? "");
        const name = `${++counter}`;
        const { port } = server.address() as AddressInfo;
        const store = `http://127.0.0.1:${port}/hfstore/${name}`;
        return send(200, {
          upload_url: `${store}?sig=fake`,
          public_url: store,
          content_type: contentType,
          upload_headers: { "Content-Type": contentType, "x-amz-tagging": "retention=temporary" },
        });
      }

      // Price quotes: Seedance is metered (described, not
      // quoted); a "noquote" prompt can't be quoted
      if (path.startsWith("/hf/estimate/") && req.method === "POST") {
        const model = path.slice("/hf/estimate/".length);
        const prompt = String((body as { prompt?: unknown })?.prompt ?? "");

        if (model.startsWith("bytedance/seedance")) {
          return send(200, { type: "description", pricing_description: "Token-metered pricing." });
        }
        if (prompt.includes("noquote")) return send(400, { detail: "Cannot estimate" });

        return send(200, { type: "estimate", credits: "0.064", usd: "0.004", discount: null });
      }

      if (req.method === "POST") {
        const prompt = String((body as { prompt?: unknown })?.prompt ?? "");
        if (prompt.includes("nocredits")) return send(403, { detail: "Not enough credits" });
        if (prompt.includes("reject")) return send(422, { detail: "duration: must be at most 30" });

        const id = `hf-${Date.now().toString(36)}-${++counter}`;
        const request = {
          status: "queued",
          request_id: id,
          status_url: `${url.origin}/hf/requests/${id}/status`,
          cancel_url: `${url.origin}/hf/requests/${id}/cancel`,
          model: path.slice("/hf/".length),
          input: body,
        };
        hfRequests.set(id, request);
        return send(200, request);
      }

      return send(404, { detail: `No fake for ${req.method} ${path}` });
    }

    const hfControl = path.match(/^\/__control\/hf\/([^/]+)$/);
    if (hfControl && req.method === "POST") {
      const id = decodeURIComponent(hfControl[1]);
      const existing = hfRequests.get(id) ?? { request_id: id, status: "queued" };
      hfRequests.set(id, { ...existing, ...(body as object) });
      return send(200, hfRequests.get(id));
    }

    if (path === "/__control/output.mp4") {
      return serveBytes(req, res, FAKE_OUTPUT_MP4, { "content-type": "video/mp4" });
    }

    if (path === "/__control/input.mp4") {
      return serveBytes(req, res, FAKE_INPUT_MP4, { "content-type": "video/mp4" });
    }

    if (path === "/__control/small.mp4") {
      return serveBytes(req, res, FAKE_SMALL_MP4, { "content-type": "video/mp4" });
    }

    if (path === "/__control/short.mp4") {
      return serveBytes(req, res, FAKE_SHORT_MP4, { "content-type": "video/mp4" });
    }

    if (path === "/__control/direct") {
      if (req.method === "POST") {
        direct.delayMs = Number((body as { delayMs?: number })?.delayMs ?? 0);
        direct.max = 0;
      }
      return send(200, { max: direct.max });
    }

    if (path === "/__control/blobs") {
      if (req.method === "POST") blobs = body as typeof blobs;
      return send(200, { blobs, requests: blobRequests });
    }

    if (!path.startsWith("/__control")) {
      requests.push({ method: req.method ?? "", path, body, bytes: raw.length });

      if (req.headers.authorization !== "Bearer test-token") {
        return send(401, { detail: "Invalid token" });
      }
    }

    // ---------- control ----------

    // A download that dies partway: promises `declared`
    // bytes, sends 1 KB, then drops the connection
    if (path === "/__control/broken.png") {
      res.writeHead(200, {
        "content-type": "image/png",
        "content-length": url.searchParams.get("declared") ?? "1048576",
      });
      res.write(Buffer.alloc(1024));
      setTimeout(() => res.destroy(), 50);
      return;
    }

    // A real-sized picture (w × h, a gradient around hue),
    // for looking at outputs in a browser
    if (path === "/__control/picture.png") {
      const w = Math.min(2400, Number(url.searchParams.get("w")) || 1200);
      const h = Math.min(2400, Number(url.searchParams.get("h")) || 800);
      res.writeHead(200, { "content-type": "image/png" });
      return res.end(gradientPng(w, h, Number(url.searchParams.get("hue")) || 200));
    }

    if (path === "/__control/output.png") {
      res.writeHead(200, { "content-type": "image/png" });
      return res.end(PNG);
    }

    if (path === "/__control/requests") {
      return send(200, requests);
    }

    const control = path.match(/^\/__control\/predictions\/([^/]+)$/);
    if (control && req.method === "POST") {
      const id = decodeURIComponent(control[1]);
      const existing = predictions.get(id) ?? { id, status: "starting" };
      predictions.set(id, { ...existing, ...(body as object) });
      return send(200, predictions.get(id));
    }

    if (control && req.method === "DELETE") {
      predictions.delete(decodeURIComponent(control[1]));
      return send(200, {});
    }

    // ---------- API (/v1/...) ----------

    const model = path.match(/^\/v1\/models\/([^/]+)\/([^/]+)$/);
    if (model && req.method === "GET") {
      const name = model[2];
      if (name === "missing") return send(404, { detail: "Not found" });
      if (name === "badtoken") return send(401, { detail: "Invalid token" });

      return send(200, {
        owner: model[1],
        name,
        description: "fake",
        latest_version: { id: "version-1", openapi_schema: name === "video-upscale" ? TOPAZ_VIDEO_SCHEMA : SCHEMA },
      });
    }

    const create = path.match(/^\/v1\/models\/([^/]+)\/([^/]+)\/predictions$/);
    if (create && req.method === "POST") {
      if (create[2] === "reject") {
        return send(422, { detail: "Input validation failed: seed must be an integer" });
      }

      const id = `test-${Date.now().toString(36)}-${++counter}`;
      const prediction: Prediction = {
        id,
        status: "starting",
        model: `${create[1]}/${create[2]}`,
        version: "version-1",
        input: (body as { input?: unknown })?.input ?? {},
        created_at: new Date().toISOString(),
      };
      predictions.set(id, prediction);
      return send(201, prediction);
    }

    const cancel = path.match(/^\/v1\/predictions\/([^/]+)\/cancel$/);
    if (cancel && req.method === "POST") {
      const prediction = predictions.get(decodeURIComponent(cancel[1]));
      if (!prediction) return send(404, { detail: "Not found" });
      prediction.status = "canceled";
      return send(200, prediction);
    }

    const get = path.match(/^\/v1\/predictions\/([^/]+)$/);
    if (get && req.method === "GET") {
      const prediction = predictions.get(decodeURIComponent(get[1]));
      return prediction ? send(200, prediction) : send(404, { detail: "Not found" });
    }

    if (path === "/v1/files" && req.method === "POST") {
      return send(201, { urls: { get: `https://replicate.delivery/fake/${++counter}.png` } });
    }

    if (path === "/v1/search") {
      return send(200, {
        models: [
          { model: { owner: "fake", name: "rare", run_count: 5 } },
          { model: { owner: "google", name: "nano-banana", run_count: 100 } },
          { model: { owner: "fake", name: "popular", run_count: 9000, cover_image_url: "http://insecure/x.png" } },
          { metadata: {} },
        ],
      });
    }

    if (path === "/v1/collections") {
      return send(200, {
        results: [
          { slug: "upscale", name: "Upscale images", description: "Make images bigger" },
          { slug: "official", name: "Official models", description: "Always on" },
        ],
      });
    }

    const collection = path.match(/^\/v1\/collections\/([^/]+)$/);
    if (collection) {
      if (collection[1] === "missing") return send(404, { detail: "Not found" });

      return send(200, {
        slug: collection[1],
        models: [
          { owner: "someone", name: "small", run_count: 10, cover_image_url: "https://img/s.png" },
          { owner: "philz1337x", name: "crystal-upscaler", run_count: 50 },
          { owner: "someone", name: "big", run_count: 5000 },
        ],
      });
    }

    send(404, { detail: `No fake for ${req.method} ${path}` });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  return {
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
