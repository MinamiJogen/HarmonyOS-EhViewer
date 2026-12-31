// Style bits: 1 = light type, 2 = clean background, 4 = patch pixels present.
// No solid rectangle ever replaces a region. A doubtful match keeps the art
// and switches the renderer to a heavier contrasting outline.
function quantile(histogram: Uint32Array, target: number): number {
  let sum = 0;
  for (let i = 0; i < 256; i++) {
    sum += histogram[i];
    if (sum >= target) return i;
  }
  return 255;
}

// Set apart glyph-sized connected components. Following a stroke *outside*
// the box is important: a balloon outline or panel rule often cuts a corner.
function selectInk(mask: Uint8Array, w: number, h: number, x0: number, y0: number,
  x1: number, y1: number): number {
  const queue = new Int32Array(mask.length);
  const offsets = [-w - 1, -w, -w + 1, -1, 1, w - 1, w, w + 1];
  const area = (x1 - x0) * (y1 - y0);
  // A sheet of screen tone repeats across both axes. A long pause made
  // of identical punctuation dots repeats along just one row or column.
  const dots = new Uint32Array(65);
  const column = new Int32Array(65);
  const row = new Int32Array(65);
  const outside = new Uint8Array(65);
  let accepted = 0;
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 1) continue;
    queue[0] = start;
    mask[start] = 2;
    let n = 1;
    let inside = 0;
    let left = w;
    let right = 0;
    let top = h;
    let bottom = 0;
    for (let i = 0; i < n; i++) {
      const p = queue[i];
      const x = p % w;
      const y = Math.floor(p / w);
      left = Math.min(x, left);
      right = Math.max(x, right);
      top = Math.min(y, top);
      bottom = Math.max(y, bottom);
      if (x >= x0 && x < x1 && y >= y0 && y < y1) inside++;
      for (let j = 0; j < 8; j++) {
        const next = p + offsets[j];
        if (mask[next] !== 1 || Math.abs(next % w - x) > 1) continue;
        queue[n++] = next;
        mask[next] = 2;
      }
    }
    const dx = right - left + 1;
    const dy = bottom - top + 1;
    const line = (dx > 8 * dy && dx > (x1 - x0) * 0.75) || (dy > 8 * dx && dy > (y1 - y0) * 0.75);
    const safe = left > 0 && top > 0 && right < w - 1 && bottom < h - 1 &&
      inside >= 0.74 * n && n >= 2 && n < area * 0.39 && !line;
    const dot = n >= 2 && dx <= 8 && dy <= 8 && n >= dx * dy * 0.55 && Math.max(dx, dy) <= 1.6 * Math.min(dx, dy);
    // Include the padding when detecting a pattern, even if the OCR box
    // itself is only a single row tall. Allow one pixel of centre jitter.
    if (dot) {
      if (!dots[n]) {
        column[n] = left + right;
        row[n] = top + bottom;
      } else {
        if (Math.abs(column[n] - left - right) > 2) column[n] = -1;
        if (Math.abs(row[n] - top - bottom) > 2) row[n] = -1;
      }
      if (!inside) outside[n] = 1;
      dots[n]++;
    }
    // 2 is protected ink, 3 is accepted ink, 4 its antialias fringe.
    if (!safe) continue;
    const value = dot ? 4 + n : 3;
    for (let i = 0; i < n; i++) mask[queue[i]] = value;
  }
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] < 3) continue;
    const size = mask[i] - 4;
    if (size > 0 && dots[size] >= 8 && (outside[size] || (row[size] < 0 && column[size] < 0))) {
      mask[i] = 2;
      continue;
    }
    const x = i % w;
    const y = Math.floor(i / w);
    mask[i] = x >= x0 && x < x1 && y >= y0 && y < y1 ? 3 : 2;
    if (mask[i] === 3) accepted++;
  }
  return accepted;
}

// Flat paper sometimes shows a second JPEG halo or an enclosed, grey
// one-pixel gap between strokes. Leaving these as interpolation endpoints
// would spread the old letters back into the repair. Only expand an existing
// stroke, without crossing a protected component or a change of paper colour.
function softenFringe(mask: Uint8Array, luma: Uint8Array, w: number, h: number, x0: number, y0: number,
  x1: number, y1: number, bg: number, lightInk: boolean, source: Uint8Array, base: number, stride: number): void {
  let r = 0;
  let g = 0;
  let b = 0;
  let squared = 0;
  let samples = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      if (Math.abs(luma[y * w + x] - bg) > 5) continue;
      const p = base + y * stride + 4 * x;
      r += source[p];
      g += source[p + 1];
      b += source[p + 2];
      squared += source[p] * source[p] + source[p + 1] * source[p + 1] + source[p + 2] * source[p + 2];
      samples++;
    }
  }
  if (samples < (x1 - x0) * (y1 - y0) * 0.5) return;
  r /= samples;
  g /= samples;
  b /= samples;
  if (squared / samples - r * r - g * g - b * b > 108) return;
  const sign = lightInk ? 1 : -1;
  const axes = [1, -1, w, -w];
  for (let y = Math.max(1, y0); y < Math.min(h - 1, y1); y++) {
    for (let x = Math.max(1, x0); x < Math.min(w - 1, x1); x++) {
      const i = y * w + x;
      const contrast = sign * (luma[i] - bg);
      if (mask[i] !== 0 || contrast < 5) continue;
      const p = base + y * stride + 4 * x;
      if (Math.min(sign * (source[p] - r), sign * (source[p + 1] - g), sign * (source[p + 2] - b)) < -5) continue;
      let protectedEdge = false;
      let fringe = false;
      for (const step of axes) {
        const near = mask[i + step];
        const far = mask[i - step];
        if (near === 2) protectedEdge = true;
        if (near !== 3 && near !== 4) continue;
        const gap = far === 3 || far === 4;
        const halo = near === 4 && far === 0 && contrast <= 28 && Math.abs(luma[i - step] - bg) <= 5 &&
          sign * (luma[i + step] - luma[i]) > 4;
        if (gap || halo) fringe = true;
      }
      // A separate value keeps this pass from growing beyond two pixels.
      if (fringe && !protectedEdge) mask[i] = 5;
    }
  }
}

// Take independent horizontal and vertical estimates from unmasked pixels.
// Prefer shorter spans to avoid dragging a shadow across a letter.
function repair(mask: Uint8Array, w: number, h: number, source: Uint8Array, patch: Uint8Array,
  base: number, stride: number, gain: number, bias: number): number {
  const distance = new Uint16Array(mask.length);
  let painted = 0;
  for (let axis = 0; axis < 2; axis++) {
    const step = axis === 0 ? 1 : w;
    const sourceStep = axis === 0 ? 4 : stride;
    const length = axis === 0 ? w : h;
    const lines = axis === 0 ? h : w;
    for (let row = 0; row < lines; row++) {
      const first = axis === 0 ? row * w : row;
      const offset = base + (axis === 0 ? row * stride : row * 4);
      let i = 0;
      while (i < length) {
        if (mask[first + i * step] < 3) {
          i++;
          continue;
        }
        const a = i - 1;
        while (i < length && mask[first + i * step] >= 3) i++;
        const b = i;
        if (a < 0 || b >= length || mask[first + a * step] !== 0 || mask[first + b * step] !== 0) continue;
        const l = offset + a * sourceStep;
        const r = offset + b * sourceStep;
        if (Math.max(Math.abs(source[l] - source[r]), Math.abs(source[l + 1] - source[r + 1]),
          Math.abs(source[l + 2] - source[r + 2])) > 60) continue;
        for (let k = a + 1; k < b; k++) {
          const index = first + k * step;
          if (distance[index] && distance[index] <= b - a) continue;
          if (!distance[index] && mask[index] === 3) painted++;
          distance[index] = b - a;
          const p = offset + k * sourceStep;
          for (let c = 0; c < 3; c++) {
            const value = (source[l + c] * (b - k) + source[r + c] * (k - a)) / (b - a);
            patch[p + c] = Math.max(0, Math.min(255, Math.round(value * gain + bias)));
          }
          patch[p + 3] = 255;
        }
      }
    }
  }
  return painted;
}

// On flat balloon paper, the immediate neighbour of an ink stroke can
// itself be a bright JPEG ringing artefact. Estimate local paper from clean
// samples in nearby tiles. Cover the antialias edge as well as the stroke,
// otherwise resizing the two layers separately reveals the old characters.
function cleanPaper(mask: Uint8Array, luma: Uint8Array, w: number, h: number, bg: number,
  source: Uint8Array, patch: Uint8Array, base: number, stride: number, gain: number, bias: number,
  outlined: boolean): void {
  const tile = Math.max(8, Math.min(20, Math.round(stride / 400)));
  const cols = Math.ceil(w / tile);
  const rows = Math.ceil(h / tile);
  const samples = new Float64Array(cols * rows * 4);
  let total = 0;
  let r = 0;
  let g = 0;
  let b = 0;
  let squared = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (mask[i] || Math.abs(luma[i] - bg) > 11) continue;
      const k = 4 * (Math.floor(y / tile) * cols + Math.floor(x / tile));
      const p = base + y * stride + x * 4;
      r += source[p];
      g += source[p + 1];
      b += source[p + 2];
      for (let c = 0; c < 3; c++) {
        samples[k + c] += source[p + c];
        squared += source[p + c] * source[p + c];
      }
      samples[k + 3]++;
      total++;
    }
  }
  if (total < w * h * 0.40 || squared / total - (r * r + g * g + b * b) / (total * total) > 165) return;
  const radius = outlined ? Math.max(3, Math.min(7, Math.round(stride / 1050))) :
    Math.max(2, Math.min(4, Math.round(stride / 2400)));
  const nearby = new Uint8Array(mask.length);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (mask[i] < 3) continue;
      for (let dy = -radius; dy <= radius; dy++) {
        if (y + dy < 1 || y + dy >= h - 1) continue;
        const line = i + dy * w;
        for (let dx = -radius; dx <= radius; dx++) {
          if (x + dx < 1 || x + dx >= w - 1 || mask[line + dx] === 2) continue;
          nearby[line + dx] = 1;
        }
      }
    }
  }
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!nearby[i]) continue;
      const p = base + y * stride + x * 4;
      if (mask[i] === 0 && !(outlined && luma[i] > bg) && (Math.abs(source[p] - r / total) > 39 ||
        Math.abs(source[p + 1] - g / total) > 39 || Math.abs(source[p + 2] - b / total) > 39)) continue;
      const tx = Math.floor(x / tile);
      const ty = Math.floor(y / tile);
      let red = 0;
      let green = 0;
      let blue = 0;
      let weight = 0;
      for (let yy = Math.max(0, ty - 1); yy <= Math.min(rows - 1, ty + 1); yy++) {
        for (let xx = Math.max(0, tx - 1); xx <= Math.min(cols - 1, tx + 1); xx++) {
          const k = 4 * (yy * cols + xx);
          const dx = (xx + 0.5) * tile - x;
          const dy = (yy + 0.5) * tile - y;
          const f = 1 / (dx * dx + dy * dy + tile * tile * 0.2);
          red += samples[k] * f;
          green += samples[k + 1] * f;
          blue += samples[k + 2] * f;
          weight += samples[k + 3] * f;
        }
      }
      if (!weight) continue;
      patch[p] = Math.max(0, Math.min(255, Math.round(red / weight * gain + bias)));
      patch[p + 1] = Math.max(0, Math.min(255, Math.round(green / weight * gain + bias)));
      patch[p + 2] = Math.max(0, Math.min(255, Math.round(blue / weight * gain + bias)));
      patch[p + 3] = 255;
    }
  }
}

export function mendLettering(source: Uint8Array, patch: Uint8Array, width: number, height: number,
  left: number, top: number, right: number, bottom: number, gain: number, bias: number,
  confirmed: boolean = false, outlined: boolean = false): number {
  const area = (right - left) * (bottom - top);
  const pad = Math.min(12, Math.max(4, Math.round(Math.min(right - left, bottom - top) * 0.1)));
  const x0 = Math.max(0, left - pad);
  const y0 = Math.max(0, top - pad);
  const w = Math.min(width, right + pad) - x0;
  const h = Math.min(height, bottom + pad) - y0;
  const histogram = new Uint32Array(256);
  const luma = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = 4 * ((y + y0) * width + x + x0);
      if (source[p + 3] < 248) return 0;
      const v = (77 * source[p] + 150 * source[p + 1] + 29 * source[p + 2]) >> 8;
      luma[y * w + x] = v;
      if (x + x0 >= left && x + x0 < right && y + y0 >= top && y + y0 < bottom) histogram[v]++;
    }
  }
  const mid = quantile(histogram, area * 0.5);
  const lo = quantile(histogram, area * 0.015);
  const hi = quantile(histogram, area * 0.985);
  const lightInk = hi - mid === mid - lo ? mid < 128 : hi - mid > mid - lo;
  const bg = quantile(histogram, area * (lightInk ? 0.35 : 0.65));
  const style = bg * gain + bias < 138 ? 1 : 0;
  let similar = 0;
  for (let v = Math.max(0, bg - 32); v <= Math.min(255, bg + 32); v++) similar += histogram[v];
  if (similar < 0.53 * area) return style;
  const threshold = Math.max(36, Math.min(76, Math.abs(bg - (lightInk ? hi : lo)) * 0.34));
  const mask = new Uint8Array(w * h);
  let ink = 0;
  for (let i = 0; i < mask.length; i++) {
    if ((lightInk ? luma[i] - bg : bg - luma[i]) <= threshold) continue;
    mask[i] = 1;
    const x = i % w + x0;
    const y = Math.floor(i / w) + y0;
    if (x >= left && x < right && y >= top && y < bottom) ink++;
  }
  if (ink < 2 || ink > area * 0.43) return style;
  const accepted = selectInk(mask, w, h, left - x0, top - y0, right - x0, bottom - y0);
  if (accepted < 2) return style;
  // Expand a stroke one pixel for JPEG/antialias fringes, without swallowing
  // components connected to the margin. Keep clean neighbours transparent.
  const directions = [1, -1, w, -w, w + 1, w - 1, 1 - w, -w - 1];
  for (let y = Math.max(1, top - y0); y < Math.min(h - 1, bottom - y0); y++) {
    for (let x = Math.max(1, left - x0); x < Math.min(w - 1, right - x0); x++) {
      const i = y * w + x;
      if (mask[i] !== 0) continue;
      for (let k = 0; k < directions.length; k++) {
        const step = directions[k];
        if (mask[i + step] !== 3 || mask[i - step] !== 0) continue;
        // Compare to the local paper, not the other end of a gradient.
        const delta = luma[i] - luma[i - step];
        if ((lightInk ? delta : -delta) > 5) {
          mask[i] = 4;
          break;
        }
      }
    }
  }
  const base = 4 * (y0 * width + x0);
  softenFringe(mask, luma, w, h, left - x0, top - y0, right - x0, bottom - y0, bg, lightInk, source, base, width * 4);
  const fixed = repair(mask, w, h, source, patch, base, width * 4, gain, bias);
  if (confirmed && fixed >= 0.9 * accepted && fixed >= 0.60 * ink) {
    cleanPaper(mask, luma, w, h, bg, source, patch, base, width * 4, gain, bias, outlined);
  }
  return style | (fixed > 0 ? 4 : 0) | (fixed >= 0.90 * accepted && fixed >= 0.60 * ink ? 2 : 0);
}
