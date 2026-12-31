import { MangaRegion } from './MangaRegions';

// Compare in full-page coordinates, before cropping and collision avoidance.
function sameFineBox(a: MangaRegion, b: MangaRegion): boolean {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return false;
  return w * h >= 0.8 * Math.max(a.width * a.height, b.width * b.height);
}

function nearFineBox(a: MangaRegion, b: MangaRegion): boolean {
  const dx = Math.abs(a.x - b.x + (a.width - b.width) / 2);
  const dy = Math.abs(a.y - b.y + (a.height - b.height) / 2);
  // A displaced copy can sit just below or beside the balloon without
  // intersecting it. Require alignment on one axis and limit the gap.
  return dx * dx + dy * dy <= 0.15 * 0.15 &&
    (dx < (a.width + b.width) * 0.5 || dy < (a.height + b.height) * 0.5) &&
    dx <= a.width + b.width && dy <= a.height + b.height;
}

function finePhrase(text: string): string {
  return text.replace(/[\s\u200b-\u200d\u2060\ufeff，。！？、；：…—「」『』“”‘’（）.,!?:;~～]/g, '');
}

// Neighbouring speakers can deliberately echo a sentence, changing only
// a name, destination or object. Leave that localized change visible.
function changedFineWord(a: string, b: string): boolean {
  let left = 0;
  const limit = Math.min(a.length, b.length);
  while (left < limit && a[left] === b[left]) left++;
  let right = 0;
  while (right < limit - left && a[a.length - 1 - right] === b[b.length - 1 - right]) right++;
  return left + right < limit && Math.max(a.length, b.length) - left - right <= 4;
}

// Allow inserted words and changed punctuation, but require both a shared
// phrase and high coverage of the entire dialogue in reading order.
function similarFinePhrase(a: string, b: string, lengths: Uint16Array): boolean {
  const omit = /[^0-9０-９零〇一二三四五六七八九十百千万亿没不无未别]/g;
  if (a.replace(omit, '') !== b.replace(omit, '')) return false;
  let shared = false;
  for (let i = 0; i + 5 <= a.length; i++) {
    if (b.includes(a.substring(i, i + 5))) {
      shared = true;
      break;
    }
  }
  if (!shared) return false;
  lengths.fill(0, 0, b.length + 1);
  for (let i = 0; i < a.length; i++) {
    let diagonal = 0;
    for (let j = 1; j <= b.length; j++) {
      const above = lengths[j];
      lengths[j] = a[i] === b[j - 1] ? diagonal + 1 : Math.max(above, lengths[j - 1]);
      diagonal = above;
    }
  }
  const common = lengths[b.length];
  return common >= 0.82 * Math.min(a.length, b.length) && 2 * common >= 0.75 * (a.length + b.length);
}

export function distinctFineRegions(rows: MangaRegion[]): MangaRegion[] {
  if (rows.length < 2) return rows;
  const phrases = rows.map((r: MangaRegion) => finePhrase(r.text));
  const lengths = new Uint16Array(193);
  // Bound fuzzy comparisons on unusually dense pages. Exact copies still
  // cost only a geometry and string comparison after this budget runs out.
  let budget = 200000;
  let result = rows;
  const kept: number[] = [];
  // Visit confirmed rows first, independent of receipt order. Only a row
  // that is actually displayed can suppress a second translation.
  for (let pass = 0; pass < 2; pass++) {
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      if (!!row.anchored !== (pass === 0)) continue;
      const a = phrases[i];
      let duplicate = false;
      for (const j of kept) {
        const other = rows[j];
        if (row.kind !== other.kind) continue;
        const b = phrases[j];
        const sameBox = sameFineBox(row, other);
        if (sameBox && (row.text === other.text || (a.length >= 4 && a === b))) {
          duplicate = true;
          break;
        }
        if (row.kind === 'title' || row.kind === 'effect' || Math.min(a.length, b.length) < 12) continue;
        if (!sameBox && (row.anchored || !other.anchored || !nearFineBox(row, other))) continue;
        if (a === b) {
          duplicate = true;
          break;
        }
        const longer = Math.max(a.length, b.length);
        const cost = a.length * b.length;
        if (longer > 192 || Math.min(a.length, b.length) < 0.7 * longer || cost > budget) continue;
        budget -= cost;
        if ((sameBox || !changedFineWord(a, b)) && similarFinePhrase(a, b, lengths)) {
          duplicate = true;
          break;
        }
      }
      if (!duplicate) {
        kept.push(i);
        continue;
      }
      // Preserve style indices and never mutate the stored job or cache.
      // Empty labels are skipped before splitting overlapping boxes.
      if (result === rows) result = rows.slice();
      result[i] = { x: row.x, y: row.y, width: row.width, height: row.height, text: '' };
    }
  }
  return result;
}
