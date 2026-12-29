import { textRecognition } from '@kit.CoreVisionKit';

// Coordinates are fractions of the whole decoded page, relative to its top left.
export interface MangaRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
}

interface LineBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  text: string;
}

function bounds(line: textRecognition.TextLine, width: number, height: number): LineBox | undefined {
  const text = line.value.trim().replace(/\s+/g, ' ');
  if (!text || line.cornerPoints.length < 4) return undefined;
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;
  for (const point of line.cornerPoints) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return undefined;
    left = Math.min(left, Math.max(0, point.x));
    top = Math.min(top, Math.max(0, point.y));
    right = Math.max(right, Math.min(width, point.x));
    bottom = Math.max(bottom, Math.min(height, point.y));
  }
  if (right - left < 4 || bottom - top < 4) return undefined;
  return { left, top, right, bottom, text };
}

// Keep native block boundaries. Within one block, compare gaps in units of
// the local font size so distant balloons and small ruby text stay separate.
function adjacent(previous: LineBox, next: LineBox): boolean {
  const a = previous.bottom - previous.top;
  const b = next.bottom - next.top;
  const size = Math.min(a, b);
  const gap = next.top - previous.bottom;
  const overlap = Math.min(previous.right, next.right) - Math.max(previous.left, next.left);
  const shorter = Math.min(previous.right - previous.left, next.right - next.left);
  return Math.max(a, b) < size * 1.8 && gap >= -size * 0.3 && gap <= size && overlap >= shorter * 0.35;
}

function overlaps(a: MangaRegion, b: MangaRegion): boolean {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 && w * h > Math.min(a.width * a.height, b.width * b.height) * 0.6;
}

function addGroup(lines: LineBox[], vertical: boolean, width: number, height: number, result: MangaRegion[]): void {
  let left = lines[0].left;
  let right = lines[0].right;
  let text = '';
  for (const line of lines) {
    left = Math.min(left, line.left);
    right = Math.max(right, line.right);
    if (text && /[A-Za-zＡ-Ｚａ-ｚ가-힣]/.test(line.text) && /[A-Za-zＡ-Ｚａ-ｚ가-힣]/.test(text)) {
      text += ' ';
    }
    text += line.text;
  }
  // Only filter after joining: a Japanese sentence can have a kanji-only line.
  if (!/[A-Za-zＡ-Ｚａ-ｚぁ-ゖァ-ヺｦ-ﾝ가-힣]/.test(text)) return;
  const top = lines[0].top;
  const bottom = lines[lines.length - 1].bottom;
  const region: MangaRegion = vertical ? {
    x: -bottom / width, y: left / height, width: (bottom - top) / width, height: (right - left) / height, text
  } : {
    x: left / width, y: top / height, width: (right - left) / width, height: (bottom - top) / height, text
  };
  if (region.width * region.height > 0.1 || result.some((other: MangaRegion) => overlaps(other, region))) return;
  result.push(region);
}

function groupLines(lines: LineBox[], vertical: boolean, width: number, height: number, result: MangaRegion[]): void {
  lines.sort((a: LineBox, b: LineBox) => a.top - b.top || a.left - b.left);
  const groups: LineBox[][] = [];
  for (const line of lines) {
    const match = groups.find((group: LineBox[]) => adjacent(group[group.length - 1], line));
    if (match) {
      match.push(line);
    } else {
      groups.push([line]);
    }
  }
  for (const group of groups) {
    addGroup(group, vertical, width, height, result);
  }
}

export function mangaRegions(blocks: textRecognition.TextBlock[], width: number, height: number): MangaRegion[] {
  const result: MangaRegion[] = [];
  for (const block of blocks) {
    const horizontal: LineBox[] = [];
    const vertical: LineBox[] = [];
    for (const line of block.lines) {
      const box = bounds(line, width, height);
      if (!box) continue;
      if (box.bottom - box.top > (box.right - box.left) * 1.35) {
        // Map top-to-bottom, right-to-left columns to ordinary reading order.
        vertical.push({ left: box.top, right: box.bottom, top: -box.right, bottom: -box.left, text: box.text });
      } else {
        horizontal.push(box);
      }
    }
    groupLines(horizontal, false, width, height, result);
    groupLines(vertical, true, width, height, result);
  }
  return result;
}
