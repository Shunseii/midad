import jpeg from "jpeg-js";
import { PNG } from "pngjs";
import { describe, expect, it } from "vitest";
import { cropScan, regionProblem } from "./scan-crop";

/** A 200×100 page: left half black, right half white. */
const halves = () => {
  const png = new PNG({ width: 200, height: 100 });
  for (let i = 0; i < 200 * 100; i += 1) {
    const value = i % 200 < 100 ? 0 : 255;
    png.data.set([value, value, value, 255], i * 4);
  }
  return new Uint8Array(PNG.sync.write(png));
};

const brightness = (bytes: Uint8Array) => {
  const image = jpeg.decode(bytes, { useTArray: true });
  let sum = 0;
  for (let i = 0; i < image.data.length; i += 4) sum += image.data[i] ?? 0;
  return { width: image.width, height: image.height, mean: sum / (image.data.length / 4) };
};

describe("cropScan", () => {
  it("shows only the asked-for part of the page, from the original pixels", () => {
    const left = brightness(cropScan({ bytes: halves(), contentType: "image/png", region: { top: 0, bottom: 1, left: 0, right: 0.4 } }).bytes);
    const right = brightness(cropScan({ bytes: halves(), contentType: "image/png", region: { top: 0, bottom: 1, left: 0.6, right: 1 } }).bytes);
    expect(left.mean).toBeLessThan(10);
    expect(right.mean).toBeGreaterThan(245);
  });

  it("enlarges a small region, at most 3×, and reports the page and crop size", () => {
    const crop = cropScan({ bytes: halves(), contentType: "image/png", region: { top: 0.5, bottom: 0.6, left: 0, right: 0.5 } });
    expect(crop.page).toEqual({ width: 200, height: 100 });
    expect(crop.crop).toEqual({ width: 100, height: 10 });
    expect(crop.zoom).toBe(3);
    expect(brightness(crop.bytes)).toMatchObject({ width: 300, height: 30 });
  });

  it("scales a large region down to the size Claude sees without shrinking", () => {
    const big = jpeg.encode({ width: 3000, height: 400, data: new Uint8Array(3000 * 400 * 4).fill(128) }, 90).data;
    const crop = cropScan({ bytes: new Uint8Array(big), contentType: "image/jpeg", region: { top: 0, bottom: 1, left: 0, right: 1 } });
    expect(brightness(crop.bytes).width).toBe(1568);
  });

  it("refuses a type it can't decode", () => {
    expect(() => cropScan({ bytes: new Uint8Array(4), contentType: "image/webp", region: { top: 0, bottom: 1, left: 0, right: 1 } })).toThrow(/can't be cropped/);
  });
});

describe("regionProblem", () => {
  it("accepts a region inside the page and refuses edges outside it, reversed or too close", () => {
    expect(regionProblem({ top: 0.3, bottom: 0.36, left: 0, right: 1 })).toBeNull();
    expect(regionProblem({ top: -0.1, bottom: 0.5, left: 0, right: 1 })).toMatch(/from 0 to 1/);
    expect(regionProblem({ top: 0.5, bottom: 0.4, left: 0, right: 1 })).toMatch(/too small/);
    expect(regionProblem({ top: 0.5, bottom: 0.51, left: 0, right: 1 })).toMatch(/too small/);
  });
});
