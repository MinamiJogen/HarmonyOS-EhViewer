import { MangaRegion } from './MangaRegions';
import { ReaderArtCrop } from '../ReaderArt';

interface MangaTextRun {
  text: string;
  x: number;
  y: number;
  maxWidth: number;
}

export interface MangaLabel {
  sourceIndex: number;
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

function verticalGlyph(char: string): string {
  // Keep the original text in storage. Use upright punctuation on the canvas.
  const pos = '…—（）「」『』《》【】，、。：；！？'.indexOf(char);
  return pos < 0 ? char : '︙︱︵︶﹁﹂﹃﹄︽︾︻︼︐︑︒︓︔︕︖'.charAt(pos);
}

function displayText(raw: string): string {
  // A model line break or zero-width space must not become a full cell
  // in a Chinese column. Retain genuine separators between Latin words.
  const text = raw.replace(/[\u200B\u2060\uFEFF]/g, '').trim().replace(/\s+/g, ' ');
  const cjk = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\ufe10-\ufe4f，。！？：；（）…—]/;
  if (!text.includes(' ') || !cjk.test(text)) return text;
  const chars = Array.from(text);
  let clean = '';
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === ' ' && (cjk.test(chars[i - 1]) || cjk.test(chars[i + 1]))) continue;
    clean += chars[i];
  }
  return clean;
}

function cellAdvance(char: string): number {
  if ('，。、,.:;'.includes(char)) return 0.46;
  if (char === ' ') return 0.36;
  return 1;
}

function typeset(mask: MangaRegion, box: MangaRegion, pageWidth: number, sourceIndex: number): MangaLabel {
  const chars = Array.from(box.text);
  const vertical = box.vertical ?? (box.height > box.width * 1.35);
  const length = (vertical ? box.height : box.width) * 0.92;
  const across = (vertical ? box.width : box.height) * 0.92;
  const advance = vertical ? 1.16 : 1;
  const spacing = 1.22;
  // Pick the largest full-width CJK grid that fits, then balance the lines.
  let lines = 1;
  let size = 0;
  // Single-character columns read as reversed horizontal text, while a stack
  // of one-character rows makes a horizontal caption look vertical.
  const maxLines = box.vertical !== undefined && chars.length > 1 ? Math.floor(chars.length / 2) : chars.length;
  // Stop adding columns once a short reply reaches a comfortable size.
  const prose = box.vertical !== undefined && box.kind !== 'title' && box.kind !== 'effect';
  const ceiling = prose ? pageWidth / 44 : Number.MAX_VALUE;
  for (let count = 1; count <= maxLines; count++) {
    const available = across / (count * spacing);
    if (available <= size) {
      break;
    }
    const candidate = Math.min(ceiling, available, length / (Math.ceil(chars.length / count) * advance));
    if (candidate > size) {
      lines = count;
      size = candidate;
      if (size === ceiling) break;
    }
  }
  const rows: string[][] = [];
  let start = 0;
  for (let remaining = lines; remaining > 0; remaining--) {
    let end = start + Math.ceil((chars.length - start) / remaining);
    if (remaining > 1) {
      if ('，。、！？：；）》」』…'.includes(chars[end]) && chars.length - end >= remaining) {
        // Never strand a column of dots. Move the preceding word with
        // the punctuation when keeping it here would shrink all columns.
        let last = end;
        while (last < chars.length && '，。、！？：；）》」』…'.includes(chars[last])) last++;
        if ((last - end > 1 || last === chars.length) && end > start + 1) end--;
        else end++;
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
      const cells = row.map((char: string) => box.vertical ? cellAdvance(char) : 1);
      let cursor = -cells.reduce((a: number, b: number) => a + b, 0) / 2;
      for (let j = 0; j < row.length; j++) {
        // Upright CJK commas and stops occupy the top of the glyph cell.
        // Align their leading edge, then advance only the space they use.
        const y = cy + (cursor + (row[j] === ' ' ? cells[j] / 2 : 0.5)) * size * advance;
        cursor += cells[j];
        runs.push({ text: box.vertical === true ? verticalGlyph(row[j]) : row[j], x: cx - offset, y, maxWidth: size });
      }
    } else {
      runs.push({ text: row.join(''), x: cx, y: cy + offset, maxWidth: length });
    }
  }
  return { mask, size, runs, sourceIndex };
}

export function mangaLabels(regions: MangaRegion[], aspect: number, width: number, height: number,
  crop?: ReaderArtCrop): MangaLabel[] {
  if (!(aspect > 0 && width > 0 && height > 0) ||
    !Number.isFinite(aspect) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return [];
  }
  // Match ImageFit.Contain in viewport vp. ReaderZoom transforms both layers afterwards.
  const w = Math.min(width, height * aspect);
  const h = Math.min(height, width / aspect);
  const originX = crop?.left ?? 0;
  const originY = crop?.top ?? 0;
  const spanX = crop?.width ?? 1;
  const spanY = crop?.height ?? 1;
  if (!(spanX > 0 && spanY > 0)) return [];
  const masks: MangaRegion[] = [];
  const boxes: MangaRegion[] = [];
  const indices: number[] = [];
  for (let index = 0; index < regions.length; index++) {
    const region = regions[index];
    const text = displayText(region.text);
    const left = Math.max(0, (region.x - originX) / spanX);
    const top = Math.max(0, (region.y - originY) / spanY);
    const right = Math.min(1, (region.x + region.width - originX) / spanX);
    const bottom = Math.min(1, (region.y + region.height - originY) / spanY);
    if (!text || !(right > left && bottom > top)) {
      continue;
    }
    const x = (width - w) / 2 + left * w;
    const y = (height - h) / 2 + top * h;
    const box: MangaRegion = { x, y, width: (right - left) * w, height: (bottom - top) * h, text,
      vertical: region.vertical, kind: region.kind };
    masks.push({ x, y, width: box.width, height: box.height, text });
    indices.push(index);
    for (const other of boxes) {
      splitOverlap(other, box);
    }
    boxes.push(box);
  }
  return boxes.map((box: MangaRegion, i: number): MangaLabel => typeset(masks[i], box, w / spanX, indices[i]));
}
