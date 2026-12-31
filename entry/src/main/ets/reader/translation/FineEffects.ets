// A short sound effect can be printed directly on the drawing. Search
// locally for a horizontal run of dark strokes with a bright keyline.
// Ordinary black-on-white lettering and lines with no halo must fail.
function outline(source: Uint8Array, w: number, x: number, y: number, radius: number): boolean {
  const at = (y * w + x) * 4 + 1;
  if (source[at] > 78) return false;
  const offset = 4 * radius;
  const line = offset * w;
  for (const step of [offset, -offset, line, -line, offset + line, offset - line, line - offset, -offset - line]) {
    if (source[at + step] >= 210 && source[at + step * 2] < 206 && source[at + step * 2] > 86) return true;
  }
  return false;
}

export function locateFineEffect(source: Uint8Array, w: number, h: number, targets: number[],
  offset: number, occupied: number[]): number[] {
  const cx = targets[offset] + targets[offset + 2] / 2;
  const cy = targets[offset + 1] + targets[offset + 3] / 2;
  const r = Math.max(2, Math.round(Math.min(w, h) / 330));
  const reach = Math.min(w, h);
  const left = Math.max(2 * r, Math.floor(cx * w - reach * 0.265));
  const right = Math.min(w - 2 * r, Math.ceil(cx * w + reach * 0.265));
  const top = Math.max(2 * r, Math.floor(cy * h - reach * 0.11));
  const bottom = Math.min(h - 2 * r, Math.ceil(cy * h + reach * 0.11));
  if (right <= left || bottom <= top) return [];
  const counts = new Uint16Array(bottom - top);
  const marks = new Uint8Array((bottom - top) * (right - left));
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      if (!outline(source, w, x, y, r)) continue;
      marks[(y - top) * (right - left) + x - left] = 1;
      counts[y - top]++;
    }
  }
  let best: number[] = [];
  let score = 0;
  let second = 0;
  const threshold = Math.max(4, Math.round(reach / 110));
  for (let a = 0; a < counts.length; a++) {
    if (counts[a] < threshold) continue;
    let b = a;
    while (b + 1 < counts.length && counts[b + 1] >= threshold) b++;
    const rowTop = a;
    a = b;
    const height = b - rowTop + 1;
    if (height < 3 * r || height > reach * 0.095) continue;
    let start = -1;
    let end = -1;
    let strength = 0;
    for (let x = left; x <= right; x++) {
      let column = 0;
      if (x < right) {
        for (let y = rowTop; y <= b; y++) column += marks[y * (right - left) + x - left];
      }
      if (column >= 2) {
        if (start < 0) start = x;
        end = x;
        strength += column;
      }
      if (start < 0 || (x < right && x - end < 5 * r)) continue;
      const width = end - start + 1;
      const density = strength / (width * height);
      const centreX = (start + end) * 0.5;
      const centreY = top + (rowTop + b) * 0.5;
      const distance = Math.hypot(centreX - cx * w, centreY - cy * h) / reach;
      let free = true;
      for (let p = 0; p < occupied.length; p += 4) {
        if (centreX / w > occupied[p] && centreX / w < occupied[p] + occupied[p + 2] &&
          centreY / h > occupied[p + 1] && centreY / h < occupied[p + 1] + occupied[p + 3]) free = false;
      }
      if (free && width >= 2.3 * height && width >= 15 * r && width <= 0.38 * reach &&
        density > 0.052 && density < 0.43 && distance < 0.17) {
        const rank = density + Math.min(0.24, width / reach) - distance;
        if (rank > score) {
          second = score;
          score = rank;
          const pad = 2 * r;
          const y0 = Math.max(0, top + rowTop - 3 * r);
          const y1 = Math.min(h, top + b + 3 * r + 1);
          best = [(start - pad) / w, y0 / h, (width + 2 * pad) / w, (y1 - y0) / h];
        } else second = Math.max(second, rank);
      }
      strength = 0;
      start = -1;
    }
  }
  return score > 0.11 && score - second > 0.05 ? best : [];
}
