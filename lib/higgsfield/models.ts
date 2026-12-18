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
// - "quoted": Higgsfield's estimate endpoint gives the
//   exact price of a run for our account, discounts
//   included (lib/higgsfield/client.ts).
// - "metered": its estimate only describes the rates in
//   words; they're in the table below, and the server
//   measures the files after the run.
// - "unreported": billed by internal AI usage Higgsfield
//   doesn't report; recorded as unpriced.
//
// Rates read from the estimate endpoint on 18 Dec 2026,
// and checked against our bills where we have runs.
// Higgsfield changes them now and then; the billed cost
// replaces ours later (lib/spend/higgsfield-billing.ts).
// --------------------------------------------------

export type HiggsfieldPriceKind = "quoted" | "metered" | "unreported";

type Resolution = "360p" | "480p" | "540p" | "720p" | "768p" | "1080p" | "2k" | "4k";

// "any": every resolution the model offers
type Rates = Partial<Record<Resolution | "any", number>>;

type MeteredPrice = {
  // "seconds": per billed second.
  // "tokens": per 1,000 video tokens, where tokens =
  // ceil(width × height × billed seconds × 24 / 1024).
  unit: "seconds" | "tokens";
  rates: Rates;
  // The rates with sound, and whether the model makes it
  // unless told not to (most do)
  soundRates?: Rates;
  silentByDefault?: boolean;
  // The rates when input videos are given
  videoRates?: Rates;
  // Added per output second in HDR
  hdrRates?: Rates;
  // Which seconds are billed: the output's (the default),
  // the input videos', or both
  bills?: "output" | "input" | "both";
  // Input seconds' own rates (else the same as output's)
  inputRates?: Rates;
  // With input videos, at these resolutions: output +
  // the longer of input and output
  billsLonger?: Resolution[];
  // Only the video being edited counts, not references
  firstInputOnly?: boolean;
  // Input seconds rounded to whole ones before billing
  roundInput?: "up" | "nearest";
  // Longest stretch of each input video that's billed
  maxInputSeconds?: number;
  // Per reference image beyond the included ones
  extraImages?: { included: number; each: number };
  // What the model makes when no resolution is given
  // (720p when not set)
  defaultResolution?: Resolution;
};

const perSecond = (rates: Rates, more: Partial<MeteredPrice> = {}): MeteredPrice => ({ unit: "seconds", rates, ...more });

const SEEDANCE_2_5 = perSecond({ "480p": 0.1177, "720p": 0.2647, "1080p": 0.6518, "4k": 1.1052 });
const SEEDANCE_2_5_WITH_VIDEO: Rates = { "480p": 0.1387, "720p": 0.3264, "1080p": 0.7858, "4k": 1.2309 };
const SEEDANCE_2_0 = perSecond({ "480p": 0.0804, "720p": 0.1735, "1080p": 0.4293, "4k": 0.8907 });

const WAN_3_0 = perSecond({ "480p": 0.0375, "720p": 0.075, "1080p": 0.15 }, { defaultResolution: "1080p" });
const WAN_3_0_PRIME = perSecond({ "480p": 0.051, "720p": 0.105, "1080p": 0.21 }, { defaultResolution: "1080p" });

const HAPPY_WAN = perSecond({ "480p": 0.05, "720p": 0.1, "1080p": 0.2 }, { bills: "both", defaultResolution: "1080p" });
const HAPPY_WAN_PRIME = perSecond(
  { "480p": 0.068, "720p": 0.14, "1080p": 0.28, "4k": 0.459 },
  {
    bills: "both",
    inputRates: { "480p": 0.0408, "720p": 0.084, "1080p": 0.168, "4k": 0.279 },
    // $0.531 in all
    hdrRates: { "4k": 0.072 },
    defaultResolution: "1080p",
  }
);

const WAN_2_6 = perSecond({ "480p": 0.0752, "720p": 0.0752, "1080p": 0.1129 });
const WAN_2_7 = perSecond({ "720p": 0.075, "1080p": 0.1125 });

const KLING_2_5_PRO = perSecond({ any: 0.0525 });
const KLING_2_6_PRO = perSecond({ any: 0.0666 }, { soundRates: { any: 0.1332 } });
const KLING_3_STD = perSecond({ any: 0.0714 }, { soundRates: { any: 0.1071 } });
const KLING_3_PRO = perSecond({ any: 0.0962 }, { soundRates: { any: 0.1443 } });
const KLING_3_4K = perSecond({ any: 0.3151 });
const KLING_3_TURBO = perSecond({ "720p": 0.0839, "1080p": 0.1049 });
// 4K ("mode": "4k") has no published rate
const KLING_O3 = perSecond(
  { "720p": 0.0683, "1080p": 0.086 },
  { soundRates: { "720p": 0.0911, "1080p": 0.1075 }, silentByDefault: true }
);
const KLING_OMNI = perSecond({ "720p": 0.0632, "1080p": 0.0837 }, { defaultResolution: "1080p" });
const KLING_4 = perSecond(
  { "720p": 0.1257, "1080p": 0.1879, "4k": 0.549 },
  { hdrRates: { "1080p": 0.047, "4k": 0.078 }, defaultResolution: "1080p" }
);
const KLING_4_VIDEO: MeteredPrice = {
  ...KLING_4,
  videoRates: { "720p": 0.1544, "1080p": 0.2336, "4k": 0.329 },
  billsLonger: ["4k"],
  maxInputSeconds: 30,
};
const KLING_4_FLASH_VIDEO = perSecond(
  { "720p": 0.094 },
  { videoRates: { "720p": 0.063 }, billsLonger: ["720p"], maxInputSeconds: 20 }
);
const KLING_4_5 = perSecond({ "480p": 0.049, "1080p": 0.197 }, { defaultResolution: "1080p" });

// Billed by the source video's length
const fromSource = (rates: Rates, more: Partial<MeteredPrice> = {}) =>
  perSecond(rates, { bills: "input", firstInputOnly: true, roundInput: "nearest", ...more });

const GENJUTSU = fromSource({ "480p": 0.154, "720p": 0.3446, "1080p": 0.8346 }, { roundInput: "up" });
const GENJUTSU_LIGHT = perSecond({ "480p": 0.0739, "720p": 0.1471, "1080p": 0.2936 });

const PIXVERSE_6 = perSecond(
  { "360p": 0.025, "540p": 0.035, "720p": 0.045, "1080p": 0.09 },
  { soundRates: { "360p": 0.035, "540p": 0.045, "720p": 0.06, "1080p": 0.115 } }
);

const METERED: Record<string, MeteredPrice> = {
  "bytedance/seedance-2.5/text-to-video": SEEDANCE_2_5,
  "bytedance/seedance-2.5/image-to-video": SEEDANCE_2_5,
  "bytedance/seedance-2.5/reference-to-video": { ...SEEDANCE_2_5, videoRates: SEEDANCE_2_5_WITH_VIDEO },
  "bytedance/seedance-2.5/video-edit": fromSource(SEEDANCE_2_5_WITH_VIDEO, { roundInput: "up" }),
  "bytedance/seedance-2.5/video-extend": perSecond(SEEDANCE_2_5_WITH_VIDEO),
  "bytedance/seedance-2.0/text-to-video": SEEDANCE_2_0,
  "bytedance/seedance-2.0/image-to-video": SEEDANCE_2_0,
  "bytedance/seedance-2.0/reference-to-video": {
    ...SEEDANCE_2_0,
    videoRates: { "480p": 0.0991, "720p": 0.2128, "1080p": 0.5183, "4k": 1.0669 },
  },
  // Only 480p and 720p are published (and offered)
  "higgsfield/cinema-studio/4.0": {
    unit: "tokens",
    rates: { "480p": 0.0214, "720p": 0.0214 },
    videoRates: { "480p": 0.01284, "720p": 0.01284 },
    bills: "both",
  },
  "alibaba/wan-3.0/text-to-video": WAN_3_0,
  "alibaba/wan-3.0/image-to-video": WAN_3_0,
  "alibaba/wan-3.0/reference-to-video": {
    ...WAN_3_0,
    videoRates: { "480p": 0.0747, "720p": 0.1493, "1080p": 0.3011 },
  },
  "alibaba/wan-3.0-prime/text-to-video": WAN_3_0_PRIME,
  "alibaba/wan-3.0-prime/image-to-video": WAN_3_0_PRIME,
  "alibaba/wan-3.0-prime/reference-to-video": {
    ...WAN_3_0_PRIME,
    videoRates: { "480p": 0.1013, "720p": 0.2084, "1080p": 0.4341 },
  },
  "alibaba/happy-wan/text-to-video": HAPPY_WAN,
  "alibaba/happy-wan/image-to-video": HAPPY_WAN,
  "alibaba/happy-wan/reference-to-video": HAPPY_WAN,
  "alibaba/happy-wan/video-edit": HAPPY_WAN,
  "alibaba/happy-wan/video-extend": HAPPY_WAN,
  "alibaba/happy-wan-prime/text-to-video": HAPPY_WAN_PRIME,
  "alibaba/happy-wan-prime/image-to-video": HAPPY_WAN_PRIME,
  "alibaba/happy-wan-prime/reference-to-video": HAPPY_WAN_PRIME,
  "alibaba/happy-wan-prime/video-edit": HAPPY_WAN_PRIME,
  "alibaba/happy-wan-prime/video-extend": HAPPY_WAN_PRIME,
  "wan/v2.6/text-to-video": WAN_2_6,
  "wan/v2.6/image-to-video": WAN_2_6,
  "wan/v2.6/reference-to-video": WAN_2_6,
  "wan/v2.7/text-to-video": WAN_2_7,
  "wan/v2.7/image-to-video": WAN_2_7,
  "wan/v2.7/reference-to-video": WAN_2_7,
  "kling-video/v2.5-turbo/standard/image-to-video": perSecond({ any: 0.0315 }),
  "kling-video/v2.5-turbo/pro/text-to-video": KLING_2_5_PRO,
  "kling-video/v2.5-turbo/pro/image-to-video": KLING_2_5_PRO,
  "kling-video/v2.6/pro/text-to-video": KLING_2_6_PRO,
  "kling-video/v2.6/pro/image-to-video": KLING_2_6_PRO,
  "kling-video/v3.0/std/text-to-video": KLING_3_STD,
  "kling-video/v3.0/std/image-to-video": KLING_3_STD,
  "kling-video/v3.0/pro/text-to-video": KLING_3_PRO,
  "kling-video/v3.0/pro/image-to-video": KLING_3_PRO,
  "kling-video/v3.0/4k/text-to-video": KLING_3_4K,
  "kling-video/v3.0/4k/image-to-video": KLING_3_4K,
  "kling-video/v3.0-turbo/text-to-video": KLING_3_TURBO,
  "kling-video/v3.0-turbo/image-to-video": KLING_3_TURBO,
  "kling-video/motion-control/std": fromSource({ any: 0.0523 }),
  "kling-video/motion-control/pro": fromSource({ any: 0.0779 }),
  "kling-video/v3/motion-control/std": fromSource({ any: 0.092 }),
  "kling-video/v3/motion-control/pro": fromSource({ any: 0.1189 }),
  "kling-video/o3/first-last-frame": { ...KLING_O3, defaultResolution: "1080p" },
  "kling-video/o3/image-reference": KLING_O3,
  "kling-video/o3/video-reference": perSecond({ "720p": 0.0945, "1080p": 0.1263 }, { defaultResolution: "1080p" }),
  "kling-video/o3/video-edit": fromSource({ "720p": 0.0945, "1080p": 0.1263 }, { maxInputSeconds: 15 }),
  "kling-video/omni/first-last-frame": KLING_OMNI,
  "kling-video/omni/image-reference": KLING_OMNI,
  "kling-video/omni/video-reference": perSecond({ "720p": 0.0945, "1080p": 0.1252 }, { defaultResolution: "1080p" }),
  "kling-video/omni/video-edit": fromSource({ "720p": 0.0945, "1080p": 0.1252 }, { maxInputSeconds: 10 }),
  "kling-video/v4.0/text-to-video": KLING_4,
  "kling-video/v4.0/image-to-video": KLING_4,
  "kling-video/v4.0/reference-to-video": KLING_4_VIDEO,
  "kling-video/v4.0/video-edit": KLING_4_VIDEO,
  // Its text and image to video are quoted
  "kling-video/v4.0-flash/reference-to-video": KLING_4_FLASH_VIDEO,
  "kling-video/v4.0-flash/video-edit": KLING_4_FLASH_VIDEO,
  "kling-video/v4.5-preview/text-to-video": KLING_4_5,
  "kling-video/v4.5-preview/image-to-video": KLING_4_5,
  "kling-video/v4.5-preview/finalize-draft": perSecond({ any: 0.197 }),
  "higgsfield/genjutsu/motion-transfer/v1.0": GENJUTSU,
  "higgsfield/genjutsu/object-swap/v1.0": GENJUTSU,
  "higgsfield/genjutsu/restyle/v1.0": { ...GENJUTSU, rates: { "480p": 0.318, "720p": 0.681, "1080p": 1.632 } },
  "higgsfield/genjutsu-light/motion-transfer/v1.0": GENJUTSU_LIGHT,
  "higgsfield/genjutsu-light/object-swap/v1.0": GENJUTSU_LIGHT,
  "pixverse/v6/text-to-video": PIXVERSE_6,
  "pixverse/v6/image-to-video": PIXVERSE_6,
  "minimax/h3/reference-to-video": perSecond({ any: 0.13 }, { extraImages: { included: 5, each: 0.08 } }),
  // Their text and image to video are quoted
  "minimax/h3-lite/reference-to-video": perSecond(
    { "480p": 0.025, "768p": 0.04 },
    { bills: "both", extraImages: { included: 5, each: 0.02 }, defaultResolution: "768p" }
  ),
  "minimax/h3-highspeed/reference-to-video": perSecond(
    { "480p": 0.04, "768p": 0.06 },
    { bills: "both", extraImages: { included: 5, each: 0.03 }, defaultResolution: "768p" }
  ),
};

// Billed by AI token usage, which the API never reports
const UNREPORTED = new Set([
  "higgsfield/ads-studio/v1.0",
  "marketing-studio/image",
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
  // Each input video's length, the edited one first
  inputVideoSeconds: number[];
  // Input videos given but not measured (before the run)
  videoInput?: boolean;
  imageCount: number;
  // The requested resolution ("" when the model has none)
  resolution: string;
  sound?: boolean;
  hdr?: boolean;
};

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

// Kling's o3 and omni name the resolution by tier
const MODE_RESOLUTION: Record<string, Resolution> = { std: "720p", pro: "1080p", "4k": "4k" };

// The settings that change a metered run's rate
export function pricedSettings(
  model: string,
  input: Record<string, unknown>
): Pick<HiggsfieldUsage, "resolution" | "sound" | "hdr"> {
  const sound = input.sound ?? input.generate_audio;

  return {
    // Drafts are always 480p, whatever was asked for
    resolution:
      input.draft === true
        ? "480p"
        : typeof input.resolution === "string" && input.resolution
          ? input.resolution
          : (MODE_RESOLUTION[String(input.mode ?? "")] ?? ""),
    sound: sound === undefined || sound === null ? !METERED[model]?.silentByDefault : sound !== "off" && sound !== false,
    hdr: input.dynamic_range === "hdr",
  };
}

const HEIGHT: Record<Resolution, number> = {
  "360p": 360,
  "480p": 480,
  "540p": 540,
  "720p": 720,
  "768p": 768,
  "1080p": 1080,
  "2k": 1440,
  "4k": 2160,
};

// "480p" for a 854×480 or 480×854 video: the nearest the
// model is priced at
function resolutionOf(usage: Pick<HiggsfieldUsage, "resolution" | "width" | "height">, rates: Rates): Resolution {
  const named = usage.resolution.toLowerCase();
  if (named) return named as Resolution;

  const short = Math.min(usage.width, usage.height);
  const offered = (Object.keys(HEIGHT) as Resolution[]).filter((resolution) => resolution in rates);
  const distance = (resolution: Resolution) => Math.abs(HEIGHT[resolution] - short);

  return offered.reduce((best, next) => (distance(next) < distance(best) ? next : best), offered[0] ?? "720p");
}

// Cost of a metered run, or null when the model or its
// resolution has no published rate
export function meteredCostUsd(model: string, usage: HiggsfieldUsage): number | null {
  const price = METERED[model];
  if (!price) return null;

  const resolution = resolutionOf(usage, price.rates);
  const at = (rates: Rates | undefined) => rates?.[resolution] ?? rates?.any;
  const hasVideo = usage.videoInput || usage.inputVideoSeconds.length > 0;

  const rate =
    (hasVideo ? at(price.videoRates) : undefined) ??
    (usage.sound ? at(price.soundRates) : undefined) ??
    at(price.rates);
  if (rate === undefined) return null;

  const counted = price.firstInputOnly ? usage.inputVideoSeconds.slice(0, 1) : usage.inputVideoSeconds;
  const input = counted.reduce((sum, seconds) => {
    const whole =
      price.roundInput === "up" ? Math.ceil(seconds) : price.roundInput === "nearest" ? Math.round(seconds) : seconds;
    return sum + Math.min(whole, price.maxInputSeconds ?? Infinity);
  }, 0);

  const bills = price.bills ?? "output";
  let output = bills === "input" ? 0 : usage.outputSeconds;
  if (hasVideo && price.billsLonger?.includes(resolution)) output += Math.max(input, usage.outputSeconds);
  const billedInput = bills === "output" ? 0 : input;

  let cost =
    price.unit === "tokens"
      ? (Math.ceil((usage.width * usage.height * (billedInput + output) * 24) / 1024) * rate) / 1000
      : billedInput * (at(price.inputRates) ?? rate) + output * rate;

  if (usage.hdr) cost += usage.outputSeconds * (at(price.hdrRates) ?? 0);

  if (price.extraImages) {
    cost += Math.max(0, usage.imageCount - price.extraImages.included) * price.extraImages.each;
  }

  return round4(cost);
}

// A 16:9 video at each resolution (what Higgsfield's
// "roughly $x per second" figures assume)
const WIDE: Record<Resolution, [number, number]> = {
  "360p": [640, 360],
  "480p": [854, 480],
  "540p": [960, 540],
  "720p": [1280, 720],
  "768p": [1366, 768],
  "1080p": [1920, 1080],
  "2k": [2560, 1440],
  "4k": [3840, 2160],
};

const urlCount = (value: unknown) =>
  (Array.isArray(value) ? value : [value]).filter(
    (item) => typeof item === "string" && item.trim()
  ).length;

// Before the run: a metered model's price for a 16:9
// video of the requested length, input videos' seconds
// not counted. Null when the length isn't known upfront.
export function approxMeteredCostUsd(
  model: string,
  input: Record<string, unknown>
): number | null {
  const price = METERED[model];
  // Billed by a source video we haven't measured
  if (!price || price.bills === "input") return null;

  const duration = Number(input.duration);
  if (!Number.isFinite(duration) || duration <= 0) return null;

  const settings = pricedSettings(model, input);
  const resolution = settings.resolution || (price.rates.any === undefined ? (price.defaultResolution ?? "720p") : "");
  const [width, height] = WIDE[resolution.toLowerCase() as Resolution] ?? WIDE["720p"];

  return meteredCostUsd(model, {
    ...settings,
    width,
    height,
    outputSeconds: duration,
    inputVideoSeconds: [],
    videoInput: urlCount(input.video_url) + urlCount(input.video_urls) > 0,
    imageCount: urlCount(input.image_urls),
    resolution,
  });
}

// Resolutions a metered model is priced at above
// `from` (e.g. what a 480p draft can be made at again)
export function higherResolutions(model: string, from: string): string[] {
  const order = Object.keys(HEIGHT) as Resolution[];
  const start = order.indexOf(from.toLowerCase() as Resolution);
  const rates = METERED[model]?.rates ?? {};
  return order.filter((resolution, index) => index > start && resolution in rates);
}

// "$0.12–$1.11 / sec" (16:9), for metered models
export function higgsfieldPriceHint(model: string): string | null {
  const price = METERED[model];
  if (!price) return null;

  const rates = [price.rates, price.soundRates, price.videoRates].flatMap((group) =>
    Object.entries(group ?? {}).map(([resolution, rate]) => {
      if (price.unit === "seconds") return rate;
      const [width, height] = WIDE[resolution as Resolution] ?? WIDE["720p"];
      return (width * height * 24 * rate) / 1024 / 1000;
    })
  );

  const low = Math.min(...rates).toFixed(2);
  const high = Math.max(...rates).toFixed(2);

  return low === high ? `$${low} / sec` : `$${low}–$${high} / sec`;
}
