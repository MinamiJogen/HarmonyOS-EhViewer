import { MangaRegion } from './MangaRegions';

interface MangaTextRun {
  text: string;
  x: number;
  y: number;
  maxWidth: number;
}

export interface MangaLabel {
  mask: MangaRegion;
  size: number;
  runs: MangaTextRun[];
}

// Keep the full mask over the source, but share any overlap between adjacent
// captions. Shrinking only the text area cannot introduce new collisions.
function splitOverlap(a: MangaRegion, b: MangaRegion): void {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const w = Math.min(a.x + a.width, b.x + b.width) - x;
  const h = Math.min(a.y + a.height, b.y + b.height) - y;
  if (w <= 0 || h <= 0) {
    return;
  }
  if (w / Math.min(a.width, b.width) < h / Math.min(a.height, b.height)) {
    const left = a.x < b.x ? a : b;
    const right = left === a ? b : a;
    const mid = x + w / 2;
    left.width = mid - left.x;
    right.width -= mid - right.x;
    right.x = mid;
  } else {
    const top = a.y < b.y ? a : b;
    const bottom = top === a ? b : a;
    const mid = y + h / 2;
    top.height = mid - top.y;
    bottom.height -= mid - bottom.y;
    bottom.y = mid;
  }
}

function typeset(mask: MangaRegion, box: MangaRegion): MangaLabel {
  const chars = Array.from(box.text);
  const vertical = box.height > box.width * 1.35;
  const length = (vertical ? box.height : box.width) * 0.92;
  const across = (vertical ? box.width : box.height) * 0.92;
  const advance = vertical ? 1.16 : 1;
  const spacing = 1.22;
  // Pick the largest full-width CJK grid that fits, then balance the lines.
  let lines = 1;
  let size = 0;
  for (let count = 1; count <= chars.length; count++) {
    const available = across / (count * spacing);
    if (available <= size) {
      break;
    }
    const candidate = Math.min(available, length / (Math.ceil(chars.length / count) * advance));
    if (candidate > size) {
      lines = count;
      size = candidate;
    }
  }
  const rows: string[][] = [];
  let start = 0;
  for (let remaining = lines; remaining > 0; remaining--) {
    let end = start + Math.ceil((chars.length - start) / remaining);
    if (remaining > 1) {
      if ('，。、！？：；）》」』…'.includes(chars[end]) && chars.length - end >= remaining) {
        end++;
      } else if ('（《「『'.includes(chars[end - 1]) && end > start + 1) {
        end--;
      }
    }
    rows.push(chars.slice(start, end));
    size = Math.min(size, length / ((end - start) * advance));
    start = end;
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const runs: MangaTextRun[] = [];
  for (let i = 0; i < rows.length; i++) {
    const offset = (i - (lines - 1) / 2) * size * spacing;
    const row = rows[i];
    if (vertical) {
      // Read each column top to bottom and the columns right to left.
      for (let j = 0; j < row.length; j++) {
        const y = cy + (j - (row.length - 1) / 2) * size * advance;
        runs.push({ text: row[j], x: cx - offset, y, maxWidth: size });
      }
    } else {
      runs.push({ text: row.join(''), x: cx, y: cy + offset, maxWidth: length });
    }
  }
  return { mask, size, runs };
}

export function mangaLabels(regions: MangaRegion[], aspect: number, width: number, height: number): MangaLabel[] {
  if (!(aspect > 0 && width > 0 && height > 0) ||
    !Number.isFinite(aspect) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return [];
  }
  // Match ImageFit.Contain in viewport vp. ReaderZoom transforms both layers afterwards.
  const w = Math.min(width, height * aspect);
  const h = Math.min(height, width / aspect);
  const masks: MangaRegion[] = [];
  const boxes: MangaRegion[] = [];
  for (const region of regions) {
    const text = region.text.trim().replace(/\s+/g, ' ');
    const left = Math.max(0, region.x);
    const top = Math.max(0, region.y);
    const right = Math.min(1, region.x + region.width);
    const bottom = Math.min(1, region.y + region.height);
    if (!text || !(right > left && bottom > top)) {
      continue;
    }
    const x = (width - w) / 2 + left * w;
    const y = (height - h) / 2 + top * h;
    const box: MangaRegion = { x, y, width: (right - left) * w, height: (bottom - top) * h, text };
    masks.push({ x, y, width: box.width, height: box.height, text });
    for (const other of boxes) {
      splitOverlap(other, box);
    }
    boxes.push(box);
  }
  return boxes.map((box: MangaRegion, i: number): MangaLabel => typeset(masks[i], box));
}
