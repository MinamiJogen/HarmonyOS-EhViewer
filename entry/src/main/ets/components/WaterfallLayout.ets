export const WATERFALL_LARGE_CARDS_KEY: string = 'waterfall_large_cards';
export const WATERFALL_COLUMN_GAP: number = 10;
export const WATERFALL_ROW_GAP: number = 12;
const PREFERRED_ITEM_WIDTH: number = 176;
const MIN_COLUMNS: number = 2;

export type WaterfallPinchHandler = (event: GestureEvent, flow: Scroller) => void;

export function waterfallAnchorIndex(flow: Scroller, x: number, y: number): number {
  const index = flow.getItemIndex(x, y);
  if (index >= 0) {
    return index;
  }
  // A centered pinch on an even number of columns often lands in the gutter.
  // Ask WaterFlow for the adjacent cards, including at a row/column intersection.
  const dx = WATERFALL_COLUMN_GAP / 2 + 1;
  const dy = WATERFALL_ROW_GAP / 2 + 1;
  for (const nearX of [x - dx, x + dx]) {
    for (const nearY of [y - dy, y + dy]) {
      const neighbor = flow.getItemIndex(nearX, nearY);
      if (neighbor >= 0) {
        return neighbor;
      }
    }
  }
  return -1;
}

function itemWidth(width: number, columns: number): number {
  return (width - WATERFALL_COLUMN_GAP * (columns - 1)) / columns;
}

// Keep the existing closest-to-176vp layout, including its preference for fewer columns on a tie.
export function standardWaterfallColumns(width: number): number {
  if (!Number.isFinite(width) || width <= 0) {
    return MIN_COLUMNS;
  }
  const ideal = (width + WATERFALL_COLUMN_GAP) / (PREFERRED_ITEM_WIDTH + WATERFALL_COLUMN_GAP);
  const lower = Math.max(MIN_COLUMNS, Math.floor(ideal));
  const higher = lower + 1;
  return Math.abs(itemWidth(width, higher) - PREFERRED_ITEM_WIDTH) <
    Math.abs(itemWidth(width, lower) - PREFERRED_ITEM_WIDTH) ? higher : lower;
}

export function waterfallLargeCardsAfterPinch(width: number, largeCards: boolean, scale: number): boolean {
  if (standardWaterfallColumns(width) <= MIN_COLUMNS || !Number.isFinite(scale) || scale <= 0) {
    return largeCards;
  }
  if (scale >= 1.12) {
    return true;
  }
  return scale <= 0.88 ? false : largeCards;
}

export function waterfallTemplate(width: number, largeCards: boolean): string {
  const standard = standardWaterfallColumns(width);
  const columns = largeCards ? Math.max(MIN_COLUMNS, standard - 1) : standard;
  return '1fr '.repeat(columns).trim();
}

export function waterfallCoverHeight(pages: number, width: number, largeCards: boolean): number {
  const height = pages > 120 ? 208 : pages > 80 ? 188 : 154;
  const standard = standardWaterfallColumns(width);
  if (!largeCards || standard <= MIN_COLUMNS) {
    return height;
  }
  return Math.round(height * itemWidth(width, standard - 1) / itemWidth(width, standard));
}
