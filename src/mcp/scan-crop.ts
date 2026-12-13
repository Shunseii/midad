import jpeg from "jpeg-js";
import { PNG } from "pngjs";

/** A part of the page, each edge a fraction of the page's width or height from its top or left. */
export type ScanRegion = { top: number; bottom: number; left: number; right: number };

type Pixels = { width: number; height: number; data: Uint8Array };

/** The long side Claude looks at an image at without scaling it down. */
const VIEW_SIDE = 1568;
/** Enlarging further only blurs the strokes. */
const MAX_ZOOM = 3;
const MIN_SPAN = 0.02;

const decode = ({ bytes, contentType }: { bytes: Uint8Array; contentType: string }): Pixels => {
  if (contentType === "image/jpeg") {
    const image = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 1024 });
    return { width: image.width, height: image.height, data: image.data };
  }
  if (contentType === "image/png") {
    const image = PNG.sync.read(Buffer.from(bytes));
    return { width: image.width, height: image.height, data: new Uint8Array(image.data) };
  }
  throw new Error(`A ${contentType} scan can't be cropped.`);
};

export const regionProblem = (region: ScanRegion): string | null => {
  const edges = [region.top, region.bottom, region.left, region.right];
  if (edges.some((edge) => !Number.isFinite(edge) || edge < 0 || edge > 1)) return "Each edge of the region is a fraction of the page, from 0 to 1.";
  if (region.bottom - region.top < MIN_SPAN || region.right - region.left < MIN_SPAN)
    return `The region is too small: bottom must be at least ${MIN_SPAN} below top, and right at least ${MIN_SPAN} past left.`;
  return null;
};

/** Bilinear sample of the source at a fractional pixel position, one channel. */
const sample = ({ src, x, y, channel }: { src: Pixels; x: number; y: number; channel: number }): number => {
  const x0 = Math.min(src.width - 1, Math.max(0, Math.floor(x)));
  const y0 = Math.min(src.height - 1, Math.max(0, Math.floor(y)));
  const x1 = Math.min(src.width - 1, x0 + 1);
  const y1 = Math.min(src.height - 1, y0 + 1);
  const fx = Math.min(1, Math.max(0, x - x0));
  const fy = Math.min(1, Math.max(0, y - y0));
  const at = (px: number, py: number) => src.data[(py * src.width + px) * 4 + channel] ?? 0;
  const topRow = at(x0, y0) * (1 - fx) + at(x1, y0) * fx;
  const bottomRow = at(x0, y1) * (1 - fx) + at(x1, y1) * fx;
  return topRow * (1 - fy) + bottomRow * fy;
};

/**
 * The region of a scan at full detail: cropped from the original pixels and scaled so its long
 * side fills the size Claude sees without shrinking, enlarged at most 3×.
 */
export const cropScan = ({ bytes, contentType, region }: { bytes: Uint8Array; contentType: string; region: ScanRegion }) => {
  const src = decode({ bytes, contentType });
  const left = Math.floor(region.left * src.width);
  const top = Math.floor(region.top * src.height);
  const cropWidth = Math.max(1, Math.ceil(region.right * src.width) - left);
  const cropHeight = Math.max(1, Math.ceil(region.bottom * src.height) - top);
  const zoom = Math.min(MAX_ZOOM, VIEW_SIDE / Math.max(cropWidth, cropHeight));
  const width = Math.max(1, Math.round(cropWidth * zoom));
  const height = Math.max(1, Math.round(cropHeight * zoom));
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    const sy = top + (y + 0.5) / zoom - 0.5;
    for (let x = 0; x < width; x += 1) {
      const sx = left + (x + 0.5) / zoom - 0.5;
      const i = (y * width + x) * 4;
      for (let channel = 0; channel < 3; channel += 1) data[i + channel] = Math.round(sample({ src, x: sx, y: sy, channel }));
      data[i + 3] = 255;
    }
  }
  const encoded = jpeg.encode({ width, height, data }, 92).data;
  return { bytes: new Uint8Array(encoded), page: { width: src.width, height: src.height }, crop: { width: cropWidth, height: cropHeight }, zoom };
};
