import { describe, expect, it } from "vitest";
import {
  approxMeteredCostUsd,
  higgsfieldPriceHint,
  higgsfieldPriceKind,
  higherResolutions,
  meteredCostUsd,
  pricedSettings,
  type HiggsfieldUsage,
} from "@/lib/higgsfield/models";

const usage = (patch: Partial<HiggsfieldUsage>): HiggsfieldUsage => ({
  width: 1280,
  height: 720,
  outputSeconds: 5,
  inputVideoSeconds: [],
  imageCount: 0,
  resolution: "720p",
  ...patch,
});

const VIDEO = "https://example.com/a.mp4";

describe("Higgsfield metered prices", () => {
  // [model, settings, what Higgsfield charged] for real
  // runs, Nov–Dec 2026
  it.each([
    ["bytedance/seedance-2.5/image-to-video", { resolution: "1080p", duration: 5 }, 3.259],
    ["bytedance/seedance-2.5/reference-to-video", { resolution: "720p", duration: 6 }, 1.5882],
    ["bytedance/seedance-2.5/reference-to-video", { resolution: "1080p", duration: 5, video_urls: [VIDEO] }, 3.929],
    ["bytedance/seedance-2.5/text-to-video", { resolution: "480p", duration: 10 }, 1.177],
    ["bytedance/seedance-2.0/reference-to-video", { resolution: "720p", duration: 10 }, 1.735],
    ["alibaba/wan-3.0/reference-to-video", { resolution: "1080p", duration: 7 }, 1.05],
    ["alibaba/wan-3.0-prime/reference-to-video", { resolution: "720p", duration: 5 }, 0.525],
    ["alibaba/happy-wan/reference-to-video", { resolution: "1080p", duration: 4, mode: "omni_reference" }, 0.8],
    ["alibaba/happy-wan-prime/image-to-video", { resolution: "1080p", duration: 5 }, 1.4],
    ["kling-video/v2.6/pro/image-to-video", { duration: 5, sound: "off" }, 0.333],
  ])("matches a real bill: %s %o", (model, input, billed) => {
    expect(higgsfieldPriceKind(model)).toBe("metered");
    expect(approxMeteredCostUsd(model, input)).toBe(billed);
  });

  it("bills the source video's length where Higgsfield does", () => {
    // A real Genjutsu bill: 17 s at 1080p, rounded up
    expect(
      meteredCostUsd("higgsfield/genjutsu/motion-transfer/v1.0", usage({ resolution: "1080p", inputVideoSeconds: [16.3] }))
    ).toBe(14.1882);
    // Seedance edit: the edited video only, rounded up
    expect(
      meteredCostUsd("bytedance/seedance-2.5/video-edit", usage({ resolution: "1080p", inputVideoSeconds: [5.2, 9] }))
    ).toBe(4.7148);
    // Kling: to the nearest second, up to 15 (o3) or 10 (omni)
    expect(meteredCostUsd("kling-video/motion-control/std", usage({ resolution: "", inputVideoSeconds: [5.4] }))).toBe(0.2615);
    expect(meteredCostUsd("kling-video/o3/video-edit", usage({ inputVideoSeconds: [40] }))).toBe(1.4175);
    expect(meteredCostUsd("kling-video/omni/video-edit", usage({ inputVideoSeconds: [40] }))).toBe(0.945);
    // Its length isn't known before the run
    expect(approxMeteredCostUsd("kling-video/o3/video-edit", { mode: "pro", duration: 5 })).toBeNull();
  });

  it("bills input and output seconds together where Higgsfield does", () => {
    expect(meteredCostUsd("alibaba/happy-wan/video-extend", usage({ inputVideoSeconds: [4] }))).toBe(0.9);
    // Input at its own rate
    expect(meteredCostUsd("alibaba/happy-wan-prime/video-extend", usage({ inputVideoSeconds: [4] }))).toBe(1.036);
    // Reference images beyond five
    expect(
      meteredCostUsd("minimax/h3-lite/reference-to-video", usage({ resolution: "768P", inputVideoSeconds: [3], imageCount: 7 }))
    ).toBe(0.36);
    expect(meteredCostUsd("minimax/h3/reference-to-video", usage({ resolution: "2K", imageCount: 7 }))).toBe(0.81);
  });

  it("bills output plus the longer of input and output for Kling 4.0 Flash, and 4.0 at 4K", () => {
    // Higgsfield's own examples
    const flash = "kling-video/v4.0-flash/video-edit";
    expect(meteredCostUsd(flash, usage({ outputSeconds: 10, inputVideoSeconds: [8] }))).toBe(1.26);
    const kling = "kling-video/v4.0/video-edit";
    expect(meteredCostUsd(kling, usage({ outputSeconds: 10, inputVideoSeconds: [3], resolution: "4k" }))).toBe(6.58);

    // Longer input costs more, each clip up to 20 s
    expect(meteredCostUsd(flash, usage({ outputSeconds: 10, inputVideoSeconds: [60] }))).toBe(1.89);
    // Below 4K, only the output
    expect(meteredCostUsd(kling, usage({ outputSeconds: 10, inputVideoSeconds: [30] }))).toBe(1.544);
    // Without a video, the plain rate
    expect(meteredCostUsd("kling-video/v4.0-flash/reference-to-video", usage({}))).toBe(0.47);
  });

  it("adds HDR", () => {
    const hdr = { duration: 10, dynamic_range: "hdr" };
    expect(approxMeteredCostUsd("kling-video/v4.0/text-to-video", { ...hdr, resolution: "1080p" })).toBe(2.349);
    expect(approxMeteredCostUsd("alibaba/happy-wan-prime/text-to-video", { ...hdr, resolution: "4k" })).toBe(5.31);
    expect(approxMeteredCostUsd("alibaba/happy-wan-prime/text-to-video", { duration: 10, resolution: "4k" })).toBe(4.59);
  });

  it("prices sound: on unless turned off, except Kling o3", () => {
    const kling = "kling-video/v3.0/pro/text-to-video";
    expect(approxMeteredCostUsd(kling, { duration: 10 })).toBe(1.443);
    expect(approxMeteredCostUsd(kling, { duration: 10, sound: "off" })).toBe(0.962);

    const pixverse = "pixverse/v6/text-to-video";
    expect(approxMeteredCostUsd(pixverse, { duration: 10, resolution: "540p" })).toBe(0.45);
    expect(approxMeteredCostUsd(pixverse, { duration: 10, resolution: "540p", generate_audio: false })).toBe(0.35);

    const o3 = "kling-video/o3/first-last-frame";
    expect(approxMeteredCostUsd(o3, { duration: 10, mode: "std" })).toBe(0.683);
    expect(approxMeteredCostUsd(o3, { duration: 10, mode: "pro", sound: "on" })).toBe(1.075);
  });

  it("reads the resolution from the settings, the mode, or the video", () => {
    expect(pricedSettings("kling-video/omni/image-reference", { mode: "pro" }).resolution).toBe("1080p");
    // Not a tier
    expect(pricedSettings("alibaba/happy-wan/text-to-video", { mode: "t2v" }).resolution).toBe("");
    // Drafts are 480p whatever was asked for
    expect(approxMeteredCostUsd("kling-video/v4.5-preview/text-to-video", { duration: 10, resolution: "1080p", draft: true })).toBe(0.49);
    // The model's default
    expect(approxMeteredCostUsd("alibaba/happy-wan/text-to-video", { duration: 5 })).toBe(1);
    // The nearest size it's priced at
    expect(
      meteredCostUsd("alibaba/wan-3.0/text-to-video", usage({ resolution: "", width: 496, height: 864 }))
    ).toBe(0.1875);
  });

  it("never invents a rate", () => {
    expect(meteredCostUsd("higgsfield/cinema-studio/4.0", usage({ resolution: "1080p" }))).toBeNull();
    // No 4K rate is published for o3
    expect(approxMeteredCostUsd("kling-video/o3/image-reference", { duration: 5, mode: "4k" })).toBeNull();
    expect(meteredCostUsd("kling-video/v4.0-flash/text-to-video", usage({}))).toBeNull();
    expect(approxMeteredCostUsd("bytedance/seedance-2.5/text-to-video", { resolution: "720p" })).toBeNull();
  });

  it("still bills Cinema Studio by video tokens", () => {
    const cinema = "higgsfield/cinema-studio/4.0";
    // 1280 × 720 × 5 × 24 / 1024 = 108,000 tokens
    expect(meteredCostUsd(cinema, usage({}))).toBe(2.3112);
    // With 3 s of input video: 172,800 at 0.6× the rate
    expect(meteredCostUsd(cinema, usage({ inputVideoSeconds: [3] }))).toBe(2.2188);
  });

  it("knows how each model is priced", () => {
    expect(higgsfieldPriceKind("kling-video/v4.0-flash/text-to-video")).toBe("quoted");
    expect(higgsfieldPriceKind("marketing-studio/image")).toBe("unreported");

    expect(higgsfieldPriceHint("bytedance/seedance-2.5/text-to-video")).toBe("$0.12–$1.11 / sec");
    expect(higgsfieldPriceHint("kling-video/v2.6/pro/text-to-video")).toBe("$0.07–$0.13 / sec");
    expect(higgsfieldPriceHint("minimax/h3/reference-to-video")).toBe("$0.13 / sec");
    expect(higgsfieldPriceHint("kling-video/v4.0-flash/text-to-video")).toBeNull();
  });

  it("offers a draft's higher resolutions", () => {
    expect(higherResolutions("bytedance/seedance-2.5/text-to-video", "480p")).toEqual(["720p", "1080p", "4k"]);
    expect(higherResolutions("alibaba/happy-wan/text-to-video", "480p")).toEqual(["720p", "1080p"]);
  });
});
