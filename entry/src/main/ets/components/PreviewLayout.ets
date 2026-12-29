import { NativeGalleryPreview } from '../ehviewer/EhNative';

export const PREVIEW_GAP: number = 8;
const PREFERRED_PORTRAIT_WIDTH: number = 104;
const MIN_PORTRAIT_WIDTH: number = 70;
const DEFAULT_RATIO: number = 5 / 7;

export interface PreviewSize {
  width: number;
  height: number;
}

export interface PreviewCell {
  item: NativeGalleryPreview;
  span: number;
  ratio: number;
  sprite?: PreviewSize;
}

interface PreviewRowMetrics {
  units: number;
  count: number;
  heightFactor: number;
}

export interface PreviewRow extends PreviewRowMetrics {
  cells: PreviewCell[];
  limit?: PreviewRowMetrics;
  key: string;
}

function spriteBounds(items: NativeGalleryPreview[]): Map<string, PreviewSize> {
  const bounds = new Map<string, PreviewSize>();
  for (const item of items) {
    if (!item.thumbUrl || item.thumbWidth <= 0 || item.thumbHeight <= 0) {
      continue;
    }
    const previous = bounds.get(item.thumbUrl);
    bounds.set(item.thumbUrl, {
      width: Math.max(previous?.width ?? 0, item.thumbOffsetX + item.thumbWidth),
      height: Math.max(previous?.height ?? 0, item.thumbOffsetY + item.thumbHeight)
    });
  }
  return bounds;
}

function previewCell(item: NativeGalleryPreview, bounds: Map<string, PreviewSize>,
  measured: Map<string, PreviewSize>): PreviewCell {
  const known = item.thumbWidth > 0 && item.thumbHeight > 0;
  const source = measured.get(item.thumbUrl);
  const sheet = bounds.get(item.thumbUrl);
  // The decoded size is authoritative for a standalone image, but for a
  // contact sheet it describes the entire sheet rather than the selected page.
  const isTile = known && sheet !== undefined &&
    (sheet.width > item.thumbWidth || sheet.height > item.thumbHeight);
  const ratio = !isTile && source && source.height > 0 ? source.width / source.height :
    (known ? item.thumbWidth / item.thumbHeight : DEFAULT_RATIO);
  const cell: PreviewCell = { item, ratio, span: ratio > 1 ? 2 : 1 };
  if (isTile && sheet) {
    // Some sheets have unused pixels beyond their final tile.
    cell.sprite = source && source.width >= sheet.width && source.height >= sheet.height ? source : sheet;
  }
  return cell;
}

function makeRow(cells: PreviewCell[]): PreviewRow {
  let units = 0;
  let heightPerUnit = 2;
  const keys: string[] = [];
  for (const cell of cells) {
    const item = cell.item;
    units += cell.span;
    // Fit every page at the same height. Spare width stays beside the image.
    heightPerUnit = Math.min(heightPerUnit, cell.span / cell.ratio);
    // A page can acquire new tile bounds while more results are appended.
    keys.push(`${item.pageUrl}|${item.thumbUrl}|${cell.ratio}|${item.thumbWidth},${item.thumbHeight}|` +
      `${item.thumbOffsetX},${item.thumbOffsetY}|${cell.sprite?.width},${cell.sprite?.height}`);
  }
  return { cells, units, count: cells.length, heightFactor: heightPerUnit / units, key: keys.join('\n') };
}

function availableImageWidth(width: number, count: number): number {
  return Math.max(0, width - PREVIEW_GAP * (count - 1));
}

// Restrict the row itself, not just its images, so the native layout weights
// keep pages together and leave the unused part of the line at the end.
export function previewRowWidth(row: PreviewRow, width: number): number {
  const limit = row.limit;
  if (!limit) {
    return width;
  }
  const unitWidth = availableImageWidth(width, limit.count) / limit.units;
  return Math.min(width, unitWidth * row.units + PREVIEW_GAP * (row.count - 1));
}

export function previewRowHeight(row: PreviewRow, width: number): number {
  const height = availableImageWidth(previewRowWidth(row, width), row.count) * row.heightFactor;
  const limit = row.limit;
  return limit ? Math.min(height, availableImageWidth(width, limit.count) * limit.heightFactor) : height;
}

export function previewRows(items: NativeGalleryPreview[], width: number,
  measured: Map<string, PreviewSize>): PreviewRow[] {
  const rows: PreviewRow[] = [];
  if (items.length === 0 || !Number.isFinite(width) || width <= 0) {
    return rows;
  }
  const target = Math.max(1, Math.round((width + PREVIEW_GAP) / (PREFERRED_PORTRAIT_WIDTH + PREVIEW_GAP)));
  const capacity = Math.max(2, Math.floor((width + PREVIEW_GAP) / (MIN_PORTRAIT_WIDTH + PREVIEW_GAP)));
  const bounds = spriteBounds(items);
  let cells: PreviewCell[] = [];
  let units = 0;
  for (const item of items) {
    const cell = previewCell(item, bounds, measured);
    if (units >= target || units + cell.span > capacity) {
      rows.push(makeRow(cells));
      cells = [];
      units = 0;
    }
    cells.push(cell);
    units += cell.span;
  }
  const tail = makeRow(cells);
  if (units < target) {
    // Keep all completed rows intact. A row ending with a landscape may
    // occupy one more unit than the target, so use its actual proportions.
    const previous = rows[rows.length - 1];
    const limit: PreviewRowMetrics = previous && previous.units >= target ?
      { units: previous.units, count: previous.count, heightFactor: previous.heightFactor } :
      { units: target, count: target, heightFactor: 1 / (DEFAULT_RATIO * target) };
    tail.limit = limit;
    // ForEach retains the row object on a key match. Include only the sizing
    // rules, leaving changes in the live viewport width to the native layout.
    tail.key += `|tail:${limit.units}:${limit.count}:${limit.heightFactor}`;
  }
  rows.push(tail);
  return rows;
}
