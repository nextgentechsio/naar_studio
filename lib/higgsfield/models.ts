// --------------------------------------------------
// HIGGSFIELD MODELS (shared by server and browser)
//
// The model list comes from Higgsfield's API (see
// lib/higgsfield/client.ts); this is what both sides need to
// show and price it. No SDK or credentials here: the
// browser imports this.
// --------------------------------------------------

// Shared with ElevenLabs' list (lib/elevenlabs/models.ts),
// whose models use the audio categories
export type HiggsfieldCategory =
  | "text-to-video"
  | "image-to-video"
  | "video-to-video"
  | "text-to-image"
  | "image-edit"
  | "text-to-speech"
  | "sound-effects"
  | "music"
  | "voice-changer"
  | "other";

// One model as the browser sees it (no input schema)
export type HiggsfieldModel = {
  id: string;
  title: string;
  description: string;
  output: "video" | "image" | "audio";
  category: HiggsfieldCategory;
  // "Text to video", "Image edit", …
  task: string;
  workflow: boolean;
};

export const CATEGORY_LABELS: Record<HiggsfieldCategory, string> = {
  "text-to-video": "Text to video",
  "image-to-video": "Image to video",
  "video-to-video": "Video to video",
  "text-to-image": "Text to image",
  "image-edit": "Image editing",
  "text-to-speech": "Text to speech",
  "sound-effects": "Sound effects",
  music: "Music",
  "voice-changer": "Voice changer",
  other: "Other",
};

export const CATEGORY_ORDER: HiggsfieldCategory[] = [
  "text-to-video",
  "image-to-video",
  "video-to-video",
  "text-to-image",
  "image-edit",
  "text-to-speech",
  "sound-effects",
  "music",
  "voice-changer",
  "other",
];

// From Higgsfield's operation types; a model that does
// several is filed under its first
export function categoryFor(operations: string[]): HiggsfieldCategory {
  const first = operations[0] ?? "";

  if (first === "text2video") return "text-to-video";
  if (first === "image2video") return "image-to-video";
  if (first === "video2video") return "video-to-video";
  if (first === "text2image") return "text-to-image";
  if (first === "image_edit") return "image-edit";
  return "other";
}

// "kling-video/v3.0/std/image-to-video" → "Image to video"
export function taskFromSlug(slug: string): string {
  const last = slug.split("/").pop() ?? "";
  if (/^v?\d/.test(last) || !/[a-z]-[a-z]/.test(last)) return "";

  return last.replace(/-/g, " ").replace(/^\w/, (letter) => letter.toUpperCase());
}

// What Higgsfield's storage accepts for input files
// (presigned uploads, see lib/higgsfield/client.ts); other types
// go to Vercel Blob
export const HIGGSFIELD_UPLOAD_TYPES = [
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/gif",
  "audio/wav",
  "audio/x-wav",
  "video/mp4",
];

// --------------------------------------------------
// INPUT VIDEO SIZE (Seedance)
//
// Seedance refuses an input video whose frame is outside
// 409,600–927,408 pixels (640×640 to 834×1112), or whose
// shape is narrower than 0.4 or wider than 2.5, with "The
// video dimensions or aspect ratio are not supported".
// A phone clip at 480×848 (407,040 px) just misses. The
// browser resizes such videos on upload (keeping their
// shape); the server checks before a run starts.
//
// Input videos must also be 4–30 seconds long (Higgsfield
// says so for Seedance; a shorter one fails with just
// "Generation failed").
// --------------------------------------------------

export type VideoLimits = {
  minPixels: number;
  maxPixels: number;
  minRatio: number;
  maxRatio: number;
  minSeconds: number;
  maxSeconds: number;
};

const SEEDANCE_VIDEO: VideoLimits = {
  minPixels: 409_600,
  maxPixels: 927_408,
  minRatio: 0.4,
  maxRatio: 2.5,
  minSeconds: 4,
  maxSeconds: 30,
};

// A length problem resizing can't fix, or null
export function videoLengthProblem(seconds: number, limits: VideoLimits): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  // Rounded down, so 3.95 s never reads as "4.0"
  const shown = String(Math.floor(seconds * 100 + 1e-6) / 100);
  // Only container rounding is let through: a 3.95 s
  // video is refused by Seedance
  if (seconds < limits.minSeconds - 0.01) {
    return `This video is ${shown} seconds long; this model needs ${limits.minSeconds} to ${limits.maxSeconds} seconds. Use a longer clip.`;
  }
  if (seconds > limits.maxSeconds + 0.01) {
    return `This video is ${shown} seconds long; this model needs ${limits.minSeconds} to ${limits.maxSeconds} seconds. Trim it and upload it again.`;
  }
  return null;
}

// The smallest side (px) a reference image may have, or
// null when we know of no limit. Wan fails a run with a
// smaller one with just "Generation failed". From our own
// runs (Dec 2026): all 12 failures had a side of 215 or
// 234, and none of 116 successes had one under 247.
export function minImageSide(model: string): number | null {
  return /^alibaba\/(happy-)?wan[^/]*\/reference-to-video$/.test(model) ? 240 : null;
}

// Seedance itself, and Cinema Studio (built on it)
export function videoLimitsFor(model: string): VideoLimits | null {
  return /^bytedance\/seedance-|^higgsfield\/cinema-studio\//.test(model) ? SEEDANCE_VIDEO : null;
}

export type VideoFit =
  | { ok: true }
  | { ok: false; resize: { width: number; height: number } }
  | { ok: false; error: string };

// Whether a width × height video fits, else the nearest
// size that does (same shape, even sides for H.264)
export function fitVideo(width: number, height: number, limits: VideoLimits): VideoFit {
  const ratio = width / height;

  if (ratio < limits.minRatio || ratio > limits.maxRatio) {
    return {
      ok: false,
      error: `This video's shape (${width}×${height}) is too narrow or wide for this model. Crop it to between 2:5 and 5:2 and try again.`,
    };
  }

  const pixels = width * height;
  if (pixels >= limits.minPixels && pixels <= limits.maxPixels) return { ok: true };

  const target = pixels < limits.minPixels ? limits.minPixels : limits.maxPixels;
  let scale = Math.sqrt(target / pixels);
  const even = (value: number) => Math.max(2, Math.round(value / 2) * 2);

  // Rounding can land just outside: nudge until it fits
  for (let step = 0; step < 50; step++) {
    const size = { width: even(width * scale), height: even(height * scale) };
    const area = size.width * size.height;
    if (area >= limits.minPixels && area <= limits.maxPixels) return { ok: false, resize: size };
    scale *= area < limits.minPixels ? 1.005 : 0.995;
  }

  return { ok: false, error: "This video's size isn't supported by this model. Resize it and try again." };
}

// --------------------------------------------------
// ASPECT RATIO BY CROPPING
//
// Image to video models without an aspect_ratio input
// (Seedance, Kling, Wan, Hailuo, …) make the video in
// the start image's shape. The form offers one anyway
// (as Higgsfield's site does); the browser crops the
// images to it before the run (lib/client/crop-image.ts).
// --------------------------------------------------

// Seedance's own ratios (its text to video offers these)
export const CROP_ASPECT_RATIOS = ["16:9", "4:3", "1:1", "3:4", "9:16", "21:9"];
// The start and end frames, which set the video's shape
// (reference images don't, and are left alone)
export const CROP_IMAGE_FIELDS = ["image_url", "end_image_url", "last_image_url"];

const hasKey = (schema: Record<string, unknown>, key: string) =>
  Object.prototype.hasOwnProperty.call(schema, key);

// From the model's own settings, so new models are covered
export function cropsToAspectRatio(model: string, schema: Record<string, unknown>): boolean {
  return /\/image-to-video$/.test(model) && hasKey(schema, "image_url") && !hasKey(schema, "aspect_ratio");
}

// Video edit and extend keep the input video's shape;
// that video is cropped instead (lib/client/resize-video.ts).
// The field holding it: video_url, or else the first of
// video_urls (Kling's edits). Null when not cropped.
export function videoCropField(model: string, schema: Record<string, unknown>): string | null {
  if (!/\/video-(edit|extend)$/.test(model) || hasKey(schema, "aspect_ratio")) return null;
  if (hasKey(schema, "video_url")) return "video_url";
  if (hasKey(schema, "video_urls")) return "video_urls";
  return null;
}

// --------------------------------------------------
// PRICES
//
// Higgsfield's API never says what a finished run cost.
// Three cases:
//
// - "quoted" (most models): Higgsfield's estimate
//   endpoint gives the exact price of a run for our
//   account, discounts included (lib/higgsfield/client.ts).
// - "metered": billed by what the run produced (the
//   video's size and length, and any input videos), by
//   the formulas below, which Higgsfield publishes. The
//   server measures the files after the run.
// - "unreported": billed by internal AI usage Higgsfield
//   doesn't report; recorded as unpriced.
//
// Metered rates are before any customer discount; the
// API never reports ours, so it's set below from our
// Higgsfield bills.
// --------------------------------------------------

export type HiggsfieldPriceKind = "quoted" | "metered" | "unreported";

type Resolution = "480p" | "720p" | "1080p" | "2k" | "4k";

type MeteredPrice = {
  // "tokens": per 1,000 video tokens, where tokens =
  // ceil(width × height × billed seconds × 24 / 1024).
  // "seconds": per billed second.
  unit: "tokens" | "seconds";
  // "any": every resolution the model offers
  rates: Partial<Record<Resolution | "any", number>>;
  // Rate multiplier when input videos are given
  videoInputFactor?: number;
  // The rate with sound (on unless "sound" is "off"), any
  // resolution
  soundRate?: number;
  // Input video seconds at this share of the rate (output
  // seconds stay at the full rate)
  inputRate?: number;
  // Which seconds are billed
  billsOutput: boolean;
  billsInputVideos: boolean;
  // Seconds rounded up to whole ones before billing
  roundUp?: { output?: boolean; input?: boolean };
  // Longest stretch of an input video that's billed
  maxInputSeconds?: number;
  // Per reference image beyond the included ones
  extraImages?: { included: number; each: number };
  // Our account's discount off the published rate, by
  // resolution (0.3 = 30% off)
  discounts?: Partial<Record<Resolution, number>>;
};

const SEEDANCE_2_5: MeteredPrice = {
  unit: "tokens",
  rates: { "480p": 0.0214, "720p": 0.0214, "1080p": 0.0234 },
  videoInputFactor: 0.6,
  billsOutput: true,
  billsInputVideos: true,
  // Billed: $3.18 for a $4.55 (list) 1080p run, but
  // the list $0.84 for a 480p one
  discounts: { "1080p": 0.3 },
};

const SEEDANCE_2_0: MeteredPrice = {
  unit: "tokens",
  rates: { "480p": 0.014, "720p": 0.014, "1080p": 0.014, "4k": 0.008 },
  videoInputFactor: 0.6,
  billsOutput: true,
  billsInputVideos: true,
};

const WAN_3_0: MeteredPrice = {
  unit: "seconds",
  rates: { "480p": 0.05, "720p": 0.1, "1080p": 0.2 },
  billsOutput: true,
  billsInputVideos: true,
};

// Higgsfield's own rule (its estimate gives this, not a
// price): output $0.068 / $0.14 / $0.28 a second at 480p /
// 720p / 1080p; input video at 0.6× that. Output seconds
// are the requested duration.
const HAPPY_WAN_PRIME: MeteredPrice = {
  unit: "seconds",
  rates: { "480p": 0.068, "720p": 0.14, "1080p": 0.28 },
  inputRate: 0.6,
  billsOutput: true,
  billsInputVideos: true,
};

// Always 1080p. Higgsfield's estimate only describes these
// rates; $0.333 billed for a 5 s run without sound agrees.
const KLING_2_6_PRO: MeteredPrice = {
  unit: "seconds",
  rates: { any: 0.0666 },
  soundRate: 0.1332,
  billsOutput: true,
  billsInputVideos: false,
};

const GENJUTSU: MeteredPrice = {
  unit: "seconds",
  rates: { "480p": 0.318, "720p": 0.681, "1080p": 1.632 },
  billsOutput: false,
  billsInputVideos: true,
  roundUp: { input: true },
};

const GENJUTSU_LIGHT: MeteredPrice = {
  unit: "seconds",
  rates: { "480p": 0.05, "720p": 0.1, "1080p": 0.2 },
  billsOutput: true,
  billsInputVideos: true,
  roundUp: { output: true },
  maxInputSeconds: 15,
};

const METERED: Record<string, MeteredPrice> = {
  "bytedance/seedance-2.5/text-to-video": SEEDANCE_2_5,
  "bytedance/seedance-2.5/image-to-video": SEEDANCE_2_5,
  "bytedance/seedance-2.5/reference-to-video": SEEDANCE_2_5,
  "bytedance/seedance-2.5/video-edit": SEEDANCE_2_5,
  "bytedance/seedance-2.5/video-extend": SEEDANCE_2_5,
  "bytedance/seedance-2.0/text-to-video": SEEDANCE_2_0,
  "bytedance/seedance-2.0/image-to-video": SEEDANCE_2_0,
  "bytedance/seedance-2.0/reference-to-video": SEEDANCE_2_0,
  // Only 480p and 720p are published (and offered)
  "higgsfield/cinema-studio/4.0": {
    ...SEEDANCE_2_5,
    rates: { "480p": 0.0214, "720p": 0.0214 },
  },
  "alibaba/wan-3.0/text-to-video": WAN_3_0,
  "alibaba/wan-3.0/image-to-video": WAN_3_0,
  "alibaba/wan-3.0/reference-to-video": WAN_3_0,
  "alibaba/wan-3.0-prime/reference-to-video": {
    ...WAN_3_0,
    rates: { "480p": 0.068, "720p": 0.14, "1080p": 0.28 },
  },
  "alibaba/happy-wan-prime/text-to-video": HAPPY_WAN_PRIME,
  "alibaba/happy-wan-prime/image-to-video": HAPPY_WAN_PRIME,
  "alibaba/happy-wan-prime/reference-to-video": HAPPY_WAN_PRIME,
  "alibaba/happy-wan-prime/video-edit": HAPPY_WAN_PRIME,
  "alibaba/happy-wan-prime/video-extend": HAPPY_WAN_PRIME,
  "kling-video/v2.6/pro/text-to-video": KLING_2_6_PRO,
  "kling-video/v2.6/pro/image-to-video": KLING_2_6_PRO,
  "higgsfield/genjutsu/motion-transfer/v1.0": GENJUTSU,
  "higgsfield/genjutsu/object-swap/v1.0": GENJUTSU,
  "higgsfield/genjutsu/restyle/v1.0": GENJUTSU,
  "higgsfield/genjutsu-light/motion-transfer/v1.0": GENJUTSU_LIGHT,
  "higgsfield/genjutsu-light/object-swap/v1.0": GENJUTSU_LIGHT,
  "minimax/h3/reference-to-video": {
    unit: "seconds",
    rates: { any: 0.13 },
    billsOutput: true,
    billsInputVideos: false,
    extraImages: { included: 5, each: 0.08 },
  },
};

// Billed by AI token usage, which the API never reports
const UNREPORTED = new Set([
  "higgsfield/ads-studio/v1.0",
  "marketing-studio/image/flare",
  "marketing-studio/image/sunburst",
]);

export function higgsfieldPriceKind(model: string): HiggsfieldPriceKind {
  if (model in METERED) return "metered";
  if (UNREPORTED.has(model)) return "unreported";
  return "quoted";
}

// What a metered run produced, as billed
export type HiggsfieldUsage = {
  // The output video
  width: number;
  height: number;
  outputSeconds: number;
  // Each input video's length
  inputVideoSeconds: number[];
  imageCount: number;
  // The requested resolution ("" when the model has none)
  resolution: string;
  // Made with sound: the default unless "sound" is "off"
  sound?: boolean;
};

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

// "480p" for a 854×480 or 480×854 video
function resolutionOf(usage: Pick<HiggsfieldUsage, "resolution" | "width" | "height">) {
  const named = usage.resolution.toLowerCase();
  if (named) return named;

  const short = Math.min(usage.width, usage.height);
  if (short <= 480) return "480p";
  if (short <= 720) return "720p";
  if (short <= 1080) return "1080p";
  if (short <= 1440) return "2k";
  return "4k";
}

// Cost of a metered run, or null when the model or its
// resolution has no published rate
export function meteredCostUsd(model: string, usage: HiggsfieldUsage): number | null {
  const price = METERED[model];
  if (!price) return null;

  const resolution = resolutionOf(usage) as Resolution;
  let rate = price.rates[resolution] ?? price.rates.any;
  if (rate === undefined) return null;
  if (usage.sound && price.soundRate !== undefined) rate = price.soundRate;

  if (usage.inputVideoSeconds.length && price.videoInputFactor) {
    rate *= price.videoInputFactor;
  }

  const input = price.billsInputVideos
    ? usage.inputVideoSeconds.reduce((sum, seconds) => {
        const billed = Math.min(seconds, price.maxInputSeconds ?? Infinity);
        return sum + (price.roundUp?.input ? Math.ceil(billed) : billed);
      }, 0)
    : 0;
  const output = price.billsOutput
    ? price.roundUp?.output
      ? Math.ceil(usage.outputSeconds)
      : usage.outputSeconds
    : 0;

  let cost =
    price.unit === "tokens"
      ? (Math.ceil((usage.width * usage.height * (input + output) * 24) / 1024) * rate) / 1000
      : (input * (price.inputRate ?? 1) + output) * rate;

  if (price.extraImages) {
    cost += Math.max(0, usage.imageCount - price.extraImages.included) * price.extraImages.each;
  }

  return round4(cost * (1 - (price.discounts?.[resolution] ?? 0)));
}

// A 16:9 video at each resolution (what Higgsfield's
// "roughly $x per second" figures assume)
const WIDE: Record<Resolution, [number, number]> = {
  "480p": [854, 480],
  "720p": [1280, 720],
  "1080p": [1920, 1080],
  "2k": [2560, 1440],
  "4k": [3840, 2160],
};

const urlCount = (value: unknown) =>
  (Array.isArray(value) ? value : [value]).filter(
    (item) => typeof item === "string" && item.trim()
  ).length;

// Before the run: a metered model's price for a 16:9
// video of the requested length, input videos not
// counted. Null when the length isn't known upfront.
export function approxMeteredCostUsd(
  model: string,
  input: Record<string, unknown>
): number | null {
  if (!(model in METERED)) return null;

  const duration = Number(input.duration);
  if (!Number.isFinite(duration) || duration <= 0) return null;

  const resolution = String(input.resolution ?? "").toLowerCase() as Resolution;
  const [width, height] = WIDE[resolution] ?? WIDE["720p"];

  return meteredCostUsd(model, {
    width,
    height,
    outputSeconds: duration,
    inputVideoSeconds: [],
    imageCount: urlCount(input.image_urls),
    resolution,
    sound: input.sound !== "off",
  });
}

// Resolutions a metered model is priced at above
// `from` (e.g. what a 480p draft can be made at again)
export function higherResolutions(model: string, from: string): string[] {
  const order: Resolution[] = ["480p", "720p", "1080p", "2k", "4k"];
  const start = order.indexOf(from.toLowerCase() as Resolution);
  const rates = METERED[model]?.rates ?? {};
  return order.filter((resolution, index) => index > start && resolution in rates);
}

// "$0.21–$1.14 / sec" (16:9), for metered models
export function higgsfieldPriceHint(model: string): string | null {
  const price = METERED[model];
  if (!price) return null;

  const perSecond = Object.entries(price.rates).map(([resolution, rate]) => {
    if (price.unit === "seconds") return rate;
    const [width, height] = WIDE[resolution as Resolution] ?? WIDE["720p"];
    return (width * height * 24 * rate) / 1024 / 1000;
  });

  const low = Math.min(...perSecond);
  const high = Math.max(...perSecond, price.soundRate ?? 0);

  return low === high
    ? `$${low.toFixed(2)} / sec`
    : `$${low.toFixed(2)}–$${high.toFixed(2)} / sec`;
}
