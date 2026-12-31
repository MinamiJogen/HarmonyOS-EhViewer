// Work on the decoded page, never the viewport. A balloon is a connected
// light surface containing dark marks that have paper on all four sides.
// Only numeric geometry crosses the worker boundary.
class Balloon {
  x: number = 0;
  y: number = 0;
  w: number = 0;
  h: number = 0;
}

// Two offset narration panels often touch without a rule across their
// intersection. The top and bottom envelopes then have parallel steps.
// Require sustained straight edges on BOTH sides so balloon tails, a
// tilted panel or a simple gap between columns never divide a sentence.
function panelStep(first: Int32Array, last: Int32Array, h: number): number {
  const w = first.length;
  if (w < 30 || h < 22) return 0;
  const margin = Math.max(9, Math.floor(w * 0.18));
  let a = margin;
  let b = margin;
  for (let x = margin + 1; x < w - margin; x++) {
    if (Math.abs(first[x] - first[x - 1]) > Math.abs(first[a] - first[a - 1])) a = x;
    if (Math.abs(last[x] - last[x - 1]) > Math.abs(last[b] - last[b - 1])) b = x;
  }
  const rise = first[a] - first[a - 1];
  const fall = last[b] - last[b - 1];
  if (Math.abs(a - b) > w * 0.1 || rise * fall <= 0 || Math.min(Math.abs(rise), Math.abs(fall)) < h * 0.09) return 0;
  const split = Math.round((a + b) / 2);
  const tolerance = Math.max(2, Math.floor(h * 0.025));
  let left = 0;
  let right = 0;
  for (let x = 0; x < w; x++) {
    const p = x < split ? a - 1 : a;
    const q = x < split ? b - 1 : b;
    if (Math.abs(first[x] - first[p]) > tolerance || Math.abs(last[x] - last[q]) > tolerance) continue;
    if (x < split) left++;
    else right++;
  }
  return left >= split * 0.72 && right >= (w - split) * 0.72 ? split : 0;
}

function balloonInk(labels: Int32Array, light: Uint8Array, width: number, height: number, id: number,
  left: number, top: number, right: number, bottom: number, shade: number,
  blobs: Balloon[], allowSplit: boolean = true): void {
  const w = right - left + 1;
  const h = bottom - top + 1;
  const first = new Int32Array(w);
  const last = new Int32Array(w);
  for (let x = left; x <= right; x++) {
    let y = top;
    while (y <= bottom && labels[y * width + x] !== id) y++;
    first[x - left] = y;
    y = bottom;
    while (y >= top && labels[y * width + x] !== id) y--;
    last[x - left] = y;
  }
  const split = allowSplit ? panelStep(first, last, h) : 0;
  if (split) {
    // Estimate paper height from the flat edges, ignoring a few notches
    // near the seam. Exclude each neighbour's lettering from this scan.
    for (const side of [0, 1]) {
      const start = side ? split : 0;
      const end = side ? w : split;
      const mid = Math.floor((start + end) / 2);
      if (last[mid] - first[mid] < 12) continue;
      balloonInk(labels, light, width, height, id, left + start, first[mid], left + end - 1, last[mid], shade,
        blobs, false);
    }
    return;
  }
  const margin = Math.max(2, Math.floor(Math.min(w, h) * 0.045));
  // The straight stepped outline confirms two separate panels. Their
  // lighter print may use grey ink, with generous whitespace between lines.
  const level = !allowSplit && shade >= 226 ? shade - 22 : Math.min(148, shade - 68);
  let x0 = right;
  let x1 = left;
  let y0 = bottom;
  let y1 = top;
  let ink = 0;
  let lines = 0;
  let gaps = 0;
  for (let y = top + margin; y <= bottom - margin; y++) {
    const at = y * width;
    let l = left;
    let r = right;
    while (l < r && labels[at + l] !== id) l++;
    while (r > l && labels[at + r] !== id) r--;
    let found = false;
    for (let x = l + margin; x <= r - margin; x++) {
      if (y < first[x - left] + margin || y > last[x - left] - margin || light[at + x] >= level) continue;
      if (light[at + x - 1] >= level) gaps++;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      found = true;
      ink++;
    }
    if (found) lines++;
  }
  const iw = x1 - x0 + 1;
  const ih = y1 - y0 + 1;
  // Reject empty interiors, panel lines, windows and solid illustrations.
  if (iw < 4 || ih < 5 || ink < 12 || lines < ih * 0.27 || gaps < lines * 1.8 ||
    ink < iw * ih * 0.075 || ink > iw * ih * 0.52 || iw * ih < w * h * 0.035 ||
    (ih > 3 * iw && lines === ih && gaps < lines * 2.25) ||
    iw > w * (allowSplit ? 0.85 : 0.94) || ih > h * (allowSplit ? 0.91 : 0.94) ||
    Math.abs(x0 + x1 - left - right) > w * 0.55 ||
    Math.abs(y0 + y1 - top - bottom) > h * 0.55) return;
  // Let short translated lines breathe, but keep clear of the border/tail.
  const px = Math.max(1, Math.min(Math.round(w * 0.075), x0 - left - 1, right - x1 - 1));
  const py = Math.max(1, Math.min(Math.round(h * 0.06), y0 - top - 1, bottom - y1 - 1));
  const result = new Balloon();
  result.x = (x0 - px) / width;
  result.y = (y0 - py) / height;
  result.w = (iw + 2 * px) / width;
  result.h = (ih + 2 * py) / height;
  if (blobs.length < 384) blobs.push(result);
}

function surfaces(source: Uint8Array, rawW: number, rawH: number): Balloon[] {
  // Limit temporary buffers and the number of pixels examined on large pages.
  const step = rawW * rawH > 700000 && Math.min(rawW, rawH) >= 600 ? 2 : 1;
  const width = Math.ceil(rawW / step);
  const height = Math.ceil(rawH / step);
  const area = width * height;
  const light = new Uint8Array(area);
  const labels = new Int32Array(area);
  const queue = new Int32Array(area);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const p = 4 * step * (y * rawW + x);
      let v = source[p + 3] < 245 ? 0 :
        (77 * source[p] + 150 * source[p + 1] + 29 * source[p + 2]) >> 8;
      // Preserve thin outlines between samples on large originals.
      if (step === 2 && x * step + 1 < rawW && y * step + 1 < rawH) {
        const down = p + rawW * 4;
        if (v > source[p + 5]) v = source[p + 5];
        if (v > source[down + 1]) v = source[down + 1];
        if (v > source[down + 5]) v = source[down + 5];
      }
      light[y * width + x] = v;
    }
  }
  const blobs: Balloon[] = [];
  const neighbours = [-1, 1, -width, width];
  const stride = [-4 * step, 4 * step, -4 * step * rawW, 4 * step * rawW];
  let budget = area * 2;
  for (let start = 0; start < area && budget > 0 && blobs.length < 384; start++) {
    if (light[start] < 145 || labels[start]) continue;
    const id = start + 1;
    queue[0] = start;
    labels[start] = id;
    let count = 1;
    let total = 0;
    let left = width;
    let right = 0;
    let top = height;
    let bottom = 0;
    for (let head = 0; head < count; head++) {
      const p = queue[head];
      const x = p % width;
      const y = (p - x) / width;
      const a = 4 * step * (y * rawW + x);
      const value = light[p];
      total += value;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      for (let j = 0; j < 4; j++) {
        const next = p + neighbours[j];
        if (next < 0 || next >= area || labels[next] || (j === 0 && x === 0) || (j === 1 && x === width - 1)) continue;
        // A soft grey gradient can cross the anti-aliased edge of white
        // narration paper. Require both samples in the same brightness band.
        const candidate = light[next];
        if (candidate < 145 || candidate < value - 27 || candidate > value + 27 ||
          (candidate >= 211) !== (value >= 211)) continue;
        // Pink paper may have the same brightness as the grey panel beside it.
        const b = a + stride[j];
        const green = source[a + 1] - source[b + 1];
        const red = source[a] - source[b] - green;
        const blue = source[a + 2] - source[b + 2] - green;
        if (red < -15 || red > 15 || blue < -15 || blue > 15) continue;
        labels[next] = id;
        queue[count++] = next;
      }
    }
    const w = right - left + 1;
    const h = bottom - top + 1;
    if (count < 120 || w < 10 || h < 14 || w > width * 0.58 || h > height * 0.44 ||
      w * h > area * 0.115 || count < w * h * 0.40 || count > w * h * 0.96) continue;
    budget -= w * h;
    balloonInk(labels, light, width, height, id, left, top, right, bottom, total / count, blobs);
  }
  return blobs;
}

export function balloonRegions(source: Uint8Array, rawW: number, rawH: number): number[] {
  if (!Number.isSafeInteger(rawW) || !Number.isSafeInteger(rawH) || rawW <= 0 || rawH <= 0 ||
    rawW * rawH > 3500000 || source.length !== rawW * rawH * 4) return [];
  const result: number[] = [];
  for (const box of surfaces(source, rawW, rawH)) result.push(box.x, box.y, box.w, box.h);
  return result;
}
