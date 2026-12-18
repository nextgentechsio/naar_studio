import { describe, expect, it } from "vitest";
import { minImageSide } from "@/lib/higgsfield/models";
import { imageSizeOf } from "@/lib/storage/image-info";

const bytes = (...parts: (string | number[])[]) =>
  Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part))));

describe("imageSizeOf", () => {
  it("reads PNG", () => {
    expect(imageSizeOf(bytes([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13], "IHDR", [0, 0, 0, 244, 0, 0, 0, 215]))).toEqual({ width: 244, height: 215 });
  });

  it("reads JPEG, past other segments and progressive frames", () => {
    const app = [0xff, 0xe0, 0, 4, 1, 2];
    const tables = [0xff, 0xc4, 0, 3, 9];
    const frame = (marker: number) => [0xff, marker, 0, 17, 8, 0x05, 0xfa, 0x0a, 0xa0, 3];
    expect(imageSizeOf(bytes([0xff, 0xd8], app, tables, frame(0xc0)))).toEqual({ width: 2720, height: 1530 });
    expect(imageSizeOf(bytes([0xff, 0xd8], app, frame(0xc2)))).toEqual({ width: 2720, height: 1530 });
  });

  it("reads WebP in its three forms", () => {
    const riff = (format: string, rest: number[]) => bytes("RIFF", [0, 0, 0, 0], "WEBP", format, [0, 0, 0, 0], rest);
    expect(imageSizeOf(riff("VP8X", [0, 0, 0, 0, 243, 0, 0, 214, 0, 0]))).toEqual({ width: 244, height: 215 });
    expect(imageSizeOf(riff("VP8 ", [0, 0, 0, 0x9d, 1, 0x2a, 244, 0, 215, 0]))).toEqual({ width: 244, height: 215 });
    const bits = 243 | (214 << 14);
    expect(imageSizeOf(riff("VP8L", [0x2f, bits & 255, (bits >> 8) & 255, (bits >> 16) & 255, (bits >> 24) & 255, 0, 0, 0, 0, 0]))).toEqual({ width: 244, height: 215 });
  });

  it("gives null for anything else, or a cut-off file", () => {
    expect(imageSizeOf(Buffer.alloc(0))).toBeNull();
    expect(imageSizeOf(Buffer.from("GIF89a, not supported here at all"))).toBeNull();
    expect(imageSizeOf(bytes([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 0, 0, 0, 0, 0, 0]))).toBeNull();
  });
});

describe("minImageSide", () => {
  it("applies to Wan's reference-to-video models only", () => {
    for (const model of ["alibaba/happy-wan", "alibaba/happy-wan-prime", "alibaba/wan-3.0", "alibaba/wan-3.0-prime"]) {
      expect(minImageSide(`${model}/reference-to-video`)).toBe(240);
    }
    expect(minImageSide("alibaba/wan-3.0/image-to-video")).toBeNull();
    expect(minImageSide("bytedance/seedance-2.5/reference-to-video")).toBeNull();
  });
});
