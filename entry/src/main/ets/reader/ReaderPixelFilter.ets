// Independent of ArkUI. Run on a task-pool thread and never edit the file or shared PixelMap.
@Concurrent
export function filterReaderPixels(buffer: ArrayBuffer, width: number, height: number, crop: boolean,
  brightness: number, contrast: number, exposure: number, sharpness: number, hdr: boolean,
  bgra: boolean = false, includeOrigin: boolean = false): ArrayBuffer {
  const pixels = new Uint8Array(buffer);
  let left = 0;
  let right = width;
  let top = 0;
  let bottom = height;
  if (crop && width > 32 && height > 32) {
    // Only remove a solid strip touching an outer edge. Stop at any content
    // or a polarity change, leave a safety gutter, reject implausibly deep borders.
    const edges: number[] = [0, 0, 0, 0];
    for (let side = 0; side < 4; side++) {
      const vertical = side < 2;
      const extent = vertical ? width : height;
      const length = vertical ? height : width;
      const limit = Math.floor(extent * 0.23);
      let polarity = 0;
      for (let depth = 0; depth <= limit; depth++) {
        const position = side % 2 === 0 ? depth : extent - depth - 1;
        let uniform = true;
        for (let along = 0; along < length; along++) {
          const p = 4 * (vertical ? along * width + position : position * width + along);
          const min = Math.min(pixels[p], pixels[p + 1], pixels[p + 2]);
          const max = Math.max(pixels[p], pixels[p + 1], pixels[p + 2]);
          const tone = min >= 245 ? 1 : max <= 10 ? -1 : 0;
          if (polarity === 0) polarity = tone;
          if (tone === 0 || tone !== polarity || pixels[p + 3] < 250) {
            uniform = false;
            break;
          }
        }
        if (!uniform) {
          edges[side] = Math.max(0, depth - 2);
          break;
        }
      }
    }
    left += edges[0];
    right -= edges[1];
    top += edges[2];
    bottom -= edges[3];
  }
  const w = right - left;
  const h = bottom - top;
  // A crop may be asymmetric. Return its origin alongside the dimensions
  // when the display needs to map original page coordinates to this bitmap.
  const header = includeOrigin ? 4 : 2;
  const output = new ArrayBuffer(4 * (header + w * h));
  const data = new Uint32Array(output);
  data[0] = w;
  data[1] = h;
  if (includeOrigin) {
    data[2] = left;
    data[3] = top;
  }
  const gain = Math.pow(2, exposure / 100);
  const slope = 1 + contrast / 100;
  const intercept = brightness * 1.5 + (1 - slope) * 127.5;
  const amount = sharpness / 200;
  const linear = new Float32Array(256);
  const hlg = new Uint16Array(4097);
  if (hdr) {
    for (let i = 0; i <= 255; i++) {
      const t = i / 255;
      linear[i] = t <= 0.04045 ? t / 12.92 : Math.pow((t + 0.055) / 1.055, 2.4);
    }
    for (let i = 0; i <= 4096; i++) {
      // Reserve headroom for SDR highlights before applying the HLG OETF.
      const t = i / 4096;
      const v = t * (0.24 + 0.20 * t * t);
      hlg[i] = Math.round(1023 * (v <= 1 / 12 ? Math.sqrt(3 * v) :
        0.17883277 * Math.log(12 * v - 0.28466892) + 0.55991073));
    }
  }
  const rgb = new Uint8Array(3);
  let pos = header;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const p = 4 * (y * width + x);
      for (let c = 0; c < 3; c++) {
        // Core Vision can return BGRA even when it was given RGBA.
        const i = p + (bgra ? 2 - c : c);
        let value = pixels[i];
        if (amount > 0 && x > 0 && x + 1 < width && y > 0 && y + 1 < height) {
          const detail = 4 * value - pixels[i - 4] - pixels[i + 4] - pixels[i - 4 * width] - pixels[i + 4 * width];
          value += detail * amount;
        }
        rgb[c] = Math.max(0, Math.min(255, Math.round(value * gain * slope + intercept)));
      }
      if (hdr) {
        const r = linear[rgb[0]];
        const g = linear[rgb[1]];
        const b = linear[rgb[2]];
        // Linear sRGB primaries to BT.2020, then 10-bit HLG.
        const red = hlg[Math.round(4096 * (0.6274 * r + 0.3293 * g + 0.0433 * b))];
        const green = hlg[Math.round(4096 * (0.0691 * r + 0.9195 * g + 0.0114 * b))];
        const blue = hlg[Math.round(4096 * (0.0164 * r + 0.0880 * g + 0.8956 * b))];
        data[pos++] = red | (green << 10) | (blue << 20) | (Math.round(pixels[p + 3] / 85) << 30);
      } else {
        data[pos++] = rgb[0] | (rgb[1] << 8) | (rgb[2] << 16) | (pixels[p + 3] << 24);
      }
    }
  }
  return output;
}
