import { MangaRegion } from './MangaRegions';

// Both coordinate sets describe the original image, before ReaderArt crops it.
// Only geometry crosses from OCR to the paid result. Never replace the translation.
export interface FineGeometry {
  boxes: FineBox[];
  kana: boolean;
}

interface FineBox extends MangaRegion {
  glyphs?: number;
}

export function fineGeometry(source: MangaRegion[]): FineGeometry {
  const boxes: FineBox[] = [];
  let kana = false;
  for (const row of source) {
    if (boxes.length >= 384) break;
    if (!(row.x >= 0 && row.y >= 0 && row.width > 0 && row.height > 0 &&
      row.x + row.width <= 1.000001 && row.y + row.height <= 1.000001)) continue;
    if (/[ぁ-ゖァ-ヺｦ-ﾝ]/.test(row.text)) kana = true;
    boxes.push({ x: row.x, y: row.y, width: row.width, height: row.height, vertical: row.vertical, text: '',
      glyphs: Array.from(row.text.trim()).length });
  }
  return { boxes, kana };
}

function centreX(r: MangaRegion): number { return r.x + r.width / 2; }
function centreY(r: MangaRegion): number { return r.y + r.height / 2; }

function intersection(a: MangaRegion, b: MangaRegion): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

// A few OCR engines return neighbouring Japanese columns as separate blocks.
// Only join full-height, tightly spaced columns belonging to the same cloud box.
// If another translated bubble claims either column, leave both independent.
function joinedColumns(regions: MangaRegion[], anchors: FineBox[]): FineBox[] {
  const groups: FineBox[][] = regions.map(() => new Array<FineBox>());
  const result: FineBox[] = [];
  const loose: FineBox[] = [];
  for (const box of anchors) {
    let owner = -1;
    if (box.vertical === true) {
      for (let i = 0; i < regions.length; i++) {
        const target = regions[i];
        if (intersection(target, box) < 0.55 * box.width * box.height) continue;
        if (owner !== -1) {
          owner = -2;
          break;
        }
        owner = i;
      }
    }
    if (owner === -1 && box.vertical) loose.push(box);
    else if (owner < 0) result.push(box);
    else groups[owner].push(box);
  }
  groups.push(loose);
  for (const group of groups) {
    group.sort((a: FineBox, b: FineBox) => a.x - b.x);
    let combined: FineBox | undefined;
    for (let n = 0; n < group.length; n++) {
      const box = group[n];
      const prev = group[n - 1];
      if (combined && prev) {
        const gap = box.x - (prev.x + prev.width);
        const stroke = Math.min(box.width, prev.width);
        const common = Math.min(box.y + box.height, prev.y + prev.height) - Math.max(box.y, prev.y);
        if (gap >= -0.2 * stroke && gap <= (group === loose ? 0.65 : 0.95) * stroke &&
          Math.max(box.width, prev.width) < 1.75 * stroke && common >= 0.72 * Math.min(box.height, prev.height)) {
          const top = Math.min(combined.y, box.y);
          combined.width = Math.max(combined.width, box.x + box.width - combined.x);
          combined.height = Math.max(combined.y + combined.height, box.y + box.height) - top;
          combined.y = top;
          combined.glyphs = (combined.glyphs ?? 0) + (box.glyphs ?? 0);
          continue;
        }
      }
      combined = { x: box.x, y: box.y, width: box.width, height: box.height, vertical: true, text: '', glyphs: box.glyphs };
      result.push(combined);
    }
  }
  return result;
}

function affinity(target: MangaRegion, box: MangaRegion): number {
  const overlap = intersection(target, box);
  if (!overlap) return 0;
  const a = target.width * target.height;
  const b = box.width * box.height;
  // Ignore tiny ruby, isolated dots and accidental whole-panel OCR blocks.
  if (b < 0.2 * a || b > 2.6 * a || overlap < 0.38 * Math.min(a, b)) return 0;
  const dx = Math.abs(centreX(target) - centreX(box)) / Math.max(target.width, box.width);
  const dy = Math.abs(centreY(target) - centreY(box)) / Math.max(target.height, box.height);
  if (dx > 0.52 || dy > 0.52) return 0;
  const iou = overlap / (a + b - overlap);
  return 0.45 * iou + 0.3 * overlap / Math.min(a, b) + 0.25 * Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy));
}

class Candidate {
  index: number = -1;
  score: number = 0;
  second: number = 0;

  consider(index: number, score: number): void {
    if (score > this.score) {
      this.second = this.score;
      this.score = score;
      this.index = index;
    } else if (score > this.second) this.second = score;
  }

  clearMatch(): boolean {
    return this.score >= 0.48 && this.score - this.second >= 0.12;
  }
}

// Model coordinates sometimes land entirely outside a narrow balloon.
// Prefer the same line of panels and a similar amount of type. Restrict a
// long jump to substantial blocks, never stray punctuation or sound effects.
function nearby(target: MangaRegion, box: FineBox, aspect: number): number {
  if (target.kind === 'title' || target.kind === 'effect' || !(aspect > 0)) return 0;
  const dx = Math.abs(centreX(target) - centreX(box));
  const dy = Math.abs(centreY(target) - centreY(box));
  const length = target.text.length;
  const glyphs = box.glyphs ?? 0;
  const area = box.width * box.height / (target.width * target.height);
  if (area < 0.055 || area > 4.5 || !glyphs || (glyphs === 1 && length > 3)) return 0;
  const ratio = (length + 2) / (glyphs + 2);
  if (ratio < 0.22 || ratio > 2.6) return 0;
  const block = Math.min(length, glyphs) >= 6 && area >= 0.18;
  const reach = block ? 0.255 : 0.13;
  const distance = Math.sqrt(dx * dx + Math.pow(1.35 * dy / aspect, 2));
  if (dy > 0.09 || distance > reach ||
    (distance > 0.15 && (dy > 0.045 || Math.max(target.height, box.height) < 0.055))) return 0;
  const text = Math.min(1, ratio / 0.7, 1.25 / ratio);
  const shape = Math.min(1, Math.sqrt(area / 0.45), Math.sqrt(1.7 / area));
  return 0.45 * (1 - distance / reach) + 0.22 * text + 0.16 * shape + 0.17 * (1 - dy / 0.09);
}

function placements(regions: MangaRegion[], anchors: FineBox[], aspect: number): number[] {
  const matched = regions.map(() => -1);
  const taken = anchors.map(() => false);
  for (let pass = 0; pass < 2; pass++) {
    const byText = regions.map(() => new Candidate());
    const byBox = anchors.map(() => new Candidate());
    for (let i = 0; i < regions.length; i++) {
      if (matched[i] >= 0) continue;
      for (let j = 0; j < anchors.length; j++) {
        if (taken[j]) continue;
        const score = pass === 0 ? affinity(regions[i], anchors[j]) : nearby(regions[i], anchors[j], aspect);
        byText[i].consider(j, score);
        byBox[j].consider(i, score);
      }
    }
    for (let i = 0; i < regions.length; i++) {
      const match = byText[i];
      const back = byBox[match.index];
      if (!match.clearMatch() || !back || back.index !== i || !back.clearMatch()) continue;
      if (pass && match.score < 0.53) continue;
      taken[match.index] = true;
      matched[i] = match.index;
    }
  }
  return matched;
}

function direction(target: MangaRegion, box: MangaRegion, aspect: number, japanese: boolean): boolean {
  if (target.kind === 'caption' || target.kind === 'title') return false;
  if (target.kind === 'dialogue' && japanese) return true;
  const ratio = (box.width * aspect) / box.height;
  if (!japanese || target.kind === 'effect') return box.vertical ?? (ratio < 1 / 1.35);
  // Earlier receipts have no semantic label. A multi-column balloon may be
  // almost square. Only strong evidence of a horizontal text strip overrides it.
  if (box.vertical === true) return true;
  if (box.vertical === false && ratio >= 1.45) return false;
  if (ratio >= 2.25 || (box.width > 0.42 && ratio > 1.4)) return false;
  return true;
}

export function alignFineRegions(regions: MangaRegion[], geometry: FineGeometry, aspect: number,
  language: string): MangaRegion[] {
  const japanese = /japanese|日本[語语]?|日[文语語]|^(?:ja|jpn?)(?:[-_]|$)/i.test(language.trim()) || geometry.kana;
  const anchors = joinedColumns(regions, geometry.boxes);
  const matches = placements(regions, anchors, aspect);
  const result: MangaRegion[] = [];
  for (let i = 0; i < regions.length; i++) {
    const target = regions[i];
    const aligned = matches[i] >= 0;
    const box = aligned ? anchors[matches[i]] : target;
    // A small original-pixel margin covers the edges of strokes missed by OCR.
    const px = aligned ? Math.min(0.004, box.width * 0.06) : 0;
    const py = aligned ? Math.min(0.004, box.height * 0.06) : 0;
    const x = Math.max(0, box.x - px);
    const y = Math.max(0, box.y - py);
    const vertical = direction(target, box, aspect, japanese);
    result.push({ x, y, width: aligned ? Math.min(1, box.x + box.width + px) - x : box.width,
      height: aligned ? Math.min(1, box.y + box.height + py) - y : box.height,
      text: target.text, kind: target.kind, vertical, anchored: aligned });
  }
  return result;
}
