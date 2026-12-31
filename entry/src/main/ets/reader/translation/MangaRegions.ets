import { textRecognition } from '@kit.CoreVisionKit';

// Coordinates are fractions of the whole decoded page, relative to its top left.
export interface MangaRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
  kind?: string;
  vertical?: boolean;
  // Display-only confidence. The persisted translation keeps its original box.
  anchored?: boolean;
}

interface LineBox {
  block: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
  text: string;
}

const KANA: RegExp = /[ぁ-ゖァ-ヺｦ-ﾝ]/;
const HAN: RegExp = /[\u3400-\u9fff]/;
const LATIN_OR_HANGUL: RegExp = /[A-Za-zＡ-Ｚａ-ｚ가-힣]/;
const JAPANESE_PHRASE: RegExp = /^[「『…]*(大丈夫[？?！!]|元気|本当|駄目)[。？?！!…」』]*$/;

function bounds(line: textRecognition.TextLine, block: number, width: number, height: number): LineBox | undefined {
  const text = line.value.trim().replace(/\s+/g, ' ');
  return pointBounds(text, line.cornerPoints, block, width, height, 4);
}

function pointBounds(text: string, points: textRecognition.PixelPoint[], block: number,
  width: number, height: number, minimum: number): LineBox | undefined {
  if (!text || points.length < 4) return undefined;
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;
  for (const point of points) {
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return undefined;
    left = Math.min(left, Math.max(0, point.x));
    top = Math.min(top, Math.max(0, point.y));
    right = Math.max(right, Math.min(width, point.x));
    bottom = Math.max(bottom, Math.min(height, point.y));
  }
  if (right <= left || bottom <= top || right - left < minimum || bottom - top < minimum) return undefined;
  return { block, left, top, right, bottom, text };
}

// Horizontal rows are grouped within a native block. Vertical columns can be
// separate blocks even inside one balloon, so a stricter test applies there.
function adjacent(previous: LineBox, next: LineBox): boolean {
  const a = previous.bottom - previous.top;
  const b = next.bottom - next.top;
  const size = Math.min(a, b);
  const gap = next.top - previous.bottom;
  const overlap = Math.min(previous.right, next.right) - Math.max(previous.left, next.left);
  const shorter = Math.min(previous.right - previous.left, next.right - next.left);
  if (previous.block !== next.block) {
    if ((!KANA.test(previous.text) && !HAN.test(previous.text)) ||
      (!KANA.test(next.text) && !HAN.test(next.text)) ||
      /[。？！?!」』]$/.test(previous.text) || /^[「『]/.test(next.text)) return false;
    // Columns can be top-aligned or centred if the last one is shorter.
    const aligned = Math.abs(previous.left - next.left) <= size ||
      Math.abs(previous.left + previous.right - next.left - next.right) <= 2 * size;
    return aligned && Math.max(a, b) <= size * 1.4 && gap >= -size * 0.15 && gap <= size * 0.6 &&
      overlap >= shorter * 0.7;
  }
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
    if (text && LATIN_OR_HANGUL.test(line.text) && LATIN_OR_HANGUL.test(text)) {
      text += ' ';
    }
    text += line.text;
  }
  // Only filter after joining: a Japanese sentence can have a kanji-only line.
  if (!KANA.test(text) && !LATIN_OR_HANGUL.test(text) && !HAN.test(text)) return;
  const top = lines[0].top;
  const bottom = lines[lines.length - 1].bottom;
  const region: MangaRegion = vertical ? {
    x: -bottom / width, y: left / height, width: (bottom - top) / width, height: (right - left) / height, text
  } : {
    x: left / width, y: top / height, width: (right - left) / width, height: (bottom - top) / height, text
  };
  if (region.width * region.height > 0.1) {
    // A tentative cross-block join must not suppress otherwise usable columns.
    if (vertical && lines.some((line: LineBox) => line.block !== lines[0].block)) {
      let start = 0;
      for (let i = 1; i <= lines.length; i++) {
        if (i === lines.length || lines[i].block !== lines[start].block) {
          addGroup(lines.slice(start, i), true, width, height, result);
          start = i;
        }
      }
    }
    return;
  }
  result.push(region);
}

function groupLines(lines: LineBox[]): LineBox[][] {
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
  return groups;
}

// Resolve containment before ordering the dialogue. Otherwise a tiny ruby
// annotation reported first can displace the full-size text underneath it.
function selectRegions(candidates: MangaRegion[], verticalKana: boolean): MangaRegion[] {
  const largest = candidates.slice().sort((a: MangaRegion, b: MangaRegion) => b.width * b.height - a.width * a.height);
  const kept: MangaRegion[] = [];
  for (const region of largest) {
    if (!kept.some((other: MangaRegion) => overlaps(other, region))) kept.push(region);
  }
  // A repeated OCR result or an isolated sound effect on a mostly Chinese
  // page should not admit every Han-only caption as Japanese.
  const kanaCount = kept.filter((region: MangaRegion) => KANA.test(region.text)).length;
  const hanCount = kept.filter((region: MangaRegion) => !KANA.test(region.text) && HAN.test(region.text)).length;
  const japanese = (verticalKana || kanaCount >= 2) && kanaCount * 2 >= hanCount;
  const result = candidates.filter((region: MangaRegion) => kept.includes(region) &&
    (japanese || KANA.test(region.text) || LATIN_OR_HANGUL.test(region.text) || JAPANESE_PHRASE.test(region.text)));
  if (!japanese && !verticalKana) return result;

  // Anchor each row to its highest balloon to avoid chaining slightly
  // overlapping boxes across multiple panels.
  result.sort((a: MangaRegion, b: MangaRegion) => a.y - b.y);
  const ordered: MangaRegion[] = [];
  for (let first = 0; first < result.length;) {
    const anchor = result[first];
    let end = first + 1;
    while (end < result.length && result[end].y - anchor.y <= Math.min(anchor.height, result[end].height) * 0.5) end++;
    const row = result.slice(first, end).sort((a: MangaRegion, b: MangaRegion) => b.x - a.x || a.y - b.y);
    for (const region of row) ordered.push(region);
    first = end;
  }
  return ordered;
}

export function mangaRegions(blocks: textRecognition.TextBlock[], width: number, height: number): MangaRegion[] {
  const result: MangaRegion[] = [];
  const vertical: LineBox[] = [];
  let verticalKana = false;
  for (let i = 0; i < blocks.length; i++) {
    const horizontal: LineBox[] = [];
    for (const line of blocks[i].lines) {
      const box = bounds(line, i, width, height);
      if (!box) continue;
      if (box.bottom - box.top > (box.right - box.left) * 1.35) {
        // Map top-to-bottom, right-to-left columns to ordinary reading order.
        if (KANA.test(box.text)) verticalKana = true;
        vertical.push({ block: i, left: box.top, right: box.bottom, top: -box.right, bottom: -box.left, text: box.text });
      } else {
        horizontal.push(box);
      }
    }
    for (const group of groupLines(horizontal)) addGroup(group, false, width, height, result);
  }
  for (const group of groupLines(vertical)) addGroup(group, true, width, height, result);
  return selectRegions(result, verticalKana);
}

// Full-book translation has no image fallback. Preserve every script, isolated
// number and punctuation mark, and use word coordinates if a line box is lost.
function fineLine(line: textRecognition.TextLine, block: number, width: number, height: number): LineBox | undefined {
  let text = line.value.trim();
  if (!text && line.words) {
    for (const word of line.words) {
      const value = word.value.trim();
      if (text && LATIN_OR_HANGUL.test(value) && LATIN_OR_HANGUL.test(text)) text += ' ';
      text += value;
    }
  }
  if (!text) return undefined;
  const box = pointBounds(text, line.cornerPoints || [], block, width, height, 0);
  if (box) return box;
  const points: textRecognition.PixelPoint[] = [];
  if (line.words) {
    for (const word of line.words) {
      for (const point of word.cornerPoints) points.push(point);
    }
  }
  const fallback = pointBounds(text, points, block, width, height, 0);
  if (!fallback) throw new Error('文字位置无效');
  return fallback;
}

function repeatedLine(a: LineBox, b: LineBox): boolean {
  const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  const area = Math.max((a.right - a.left) * (a.bottom - a.top), (b.right - b.left) * (b.bottom - b.top));
  return w > 0 && h > 0 && w * h >= area * 0.85;
}

function joinedBox(lines: LineBox[]): LineBox {
  let left = lines[0].left;
  let right = lines[0].right;
  let top = lines[0].top;
  let bottom = lines[0].bottom;
  let text = '';
  for (const line of lines) {
    left = Math.min(left, line.left);
    top = Math.min(top, line.top);
    right = Math.max(right, line.right);
    bottom = Math.max(bottom, line.bottom);
    if (text && LATIN_OR_HANGUL.test(line.text) && LATIN_OR_HANGUL.test(text)) text += ' ';
    text += line.text;
  }
  return { block: lines[0].block, left, top, right, bottom, text };
}

function columnBox(box: LineBox): LineBox {
  return { block: box.block, left: box.top, right: box.bottom, top: -box.right, bottom: -box.left, text: box.text };
}

function fineRegion(box: LineBox, width: number, height: number): MangaRegion {
  return { x: box.left / width, y: box.top / height, width: (box.right - box.left) / width,
    height: (box.bottom - box.top) / height, text: box.text };
}

export function fineRegions(ocr: textRecognition.TextRecognitionResult, width: number, height: number,
  joinSingles: boolean = true, anchors: boolean = false): MangaRegion[] {
  if (!Array.isArray(ocr.blocks) || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new Error('文字识别结果无效');
  }
  const result: MangaRegion[] = [];
  const seen = new Map<string, LineBox[]>();
  const columns: LineBox[] = [];
  const characters: LineBox[] = [];
  let rightFirst = false;
  for (let i = 0; i < ocr.blocks.length; i++) {
    const block = ocr.blocks[i];
    if (anchors && (!block || !Array.isArray(block.lines))) continue;
    const horizontal: LineBox[] = [];
    const singles: LineBox[] = [];
    let located = false;
    for (const line of block.lines) {
      let box: LineBox | undefined;
      try {
        box = fineLine(line, i, width, height);
      } catch (error) {
        // Reader alignment is best effort. A bad line cannot invalidate its
        // neighbours. Source extraction for translation remains strict.
        if (anchors) continue;
        throw error as Error;
      }
      if (!box) continue;
      if (anchors && /[\ufffd\u0000-\u0008]/.test(box.text)) continue;
      located = true;
      const matches: LineBox[] = seen.get(box.text) ?? [];
      const locatedBox = box;
      if (matches.some((item: LineBox) => repeatedLine(item, locatedBox))) continue;
      matches.push(box);
      seen.set(box.text, matches);
      const h = box.bottom - box.top;
      const w = box.right - box.left;
      if (KANA.test(box.text)) rightFirst = true;
      if (h > w * 1.35) {
        if (HAN.test(box.text)) rightFirst = true;
        columns.push(columnBox(box));
      } else if (box.text.length === 1 && h >= w * 0.65 && (KANA.test(box.text) || HAN.test(box.text))) {
        if (joinSingles) singles.push(box);
        else characters.push(box);
      } else {
        horizontal.push(box);
      }
    }
    if (!anchors && !located && block.value?.trim()) throw new Error('缺少文字位置');
    // A square glyph may also be the short final line of a longer balloon.
    for (const single of singles) {
      const column = columnBox(single);
      if (columns.some((other: LineBox) => other.block === i && (adjacent(other, column) || adjacent(column, other)))) {
        columns.push(column);
      } else if (horizontal.some((other: LineBox) => adjacent(other, single) || adjacent(single, other))) {
        horizontal.push(single);
      } else {
        characters.push(single);
      }
    }
    for (const lines of groupLines(horizontal)) {
      const region = fineRegion(joinedBox(lines), width, height);
      if (anchors && region.text.length > 1) region.vertical = false;
      result.push(region);
    }
  }
  // Vertical OCR sometimes reports an individual square for each character.
  // Build the columns top-to-bottom before joining adjacent columns right-to-left.
  for (const lines of groupLines(characters)) {
    const box = joinedBox(lines);
    if (lines.length > 1) {
      rightFirst = true;
      columns.push(columnBox(box));
    } else {
      result.push(fineRegion(box, width, height));
    }
  }
  for (const lines of groupLines(columns)) {
    const box = joinedBox(lines);
    const region: MangaRegion = { x: -box.bottom / width, y: box.left / height, width: (box.bottom - box.top) / width,
      height: (box.right - box.left) / height, text: box.text };
    // Preserve the direction of the individual columns. Their union can
    // become square or even wide when a balloon contains several columns.
    if (anchors && region.text.length > 1) region.vertical = true;
    result.push(region);
  }
  if (!anchors && !result.length && ocr.value?.trim()) throw new Error('缺少文字位置');
  result.sort((a: MangaRegion, b: MangaRegion) => a.y - b.y);
  const ordered: MangaRegion[] = [];
  for (let first = 0; first < result.length;) {
    const anchor = result[first];
    let end = first + 1;
    while (end < result.length && result[end].y - anchor.y <= Math.min(anchor.height, result[end].height) * 0.5) end++;
    const row = result.slice(first, end).sort((a: MangaRegion, b: MangaRegion) =>
      (rightFirst ? b.x - a.x : a.x - b.x) || a.y - b.y);
    for (const region of row) ordered.push(region);
    first = end;
  }
  return ordered;
}
