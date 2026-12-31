// Keep the underlying page number stable when the view changes or the window folds.
export class ReaderLayout {
  continuous: boolean = false;
  dual: boolean = false;
  cover: boolean = false;
  offset: boolean = false;
  crop: boolean = false;
  superResolution: boolean = false;
  hdr: boolean = false;
  brightness: number = 0;
  contrast: number = 0;
  exposure: number = 0;
  sharpness: number = 0;
  tapSize: number = 30;
  tapMode: number = 0;
  doubleTap: number = 0;
  fixedScale: number = 150;
  direction: string = '1';
  scaling: string = '3';
  start: string = '1';
  rotation: string = '0';
  // Optional so layouts saved before separate strip zoom still load.
  pagedDirection?: string;
  pagedScaling?: string;
  pagedFixedScale?: number;
  stripScale?: number;
}

export interface ReaderPreset {
  name: string;
  layout: ReaderLayout;
}

// The display, input and cover choices belong to the layout, not to a mode
// button. Strip zoom is the only zoom that spans consecutive images.
export function switchReaderMode(value: ReaderLayout, mode: number): void {
  const strip = mode === 2;
  if (strip && !value.continuous) {
    value.pagedDirection = value.direction;
    value.pagedScaling = value.scaling;
    value.pagedFixedScale = value.fixedScale;
    value.direction = '2';
    const scale = value.stripScale ?? 100;
    value.scaling = scale > 100 ? '4' : '1';
    value.fixedScale = scale > 100 ? scale : 150;
  } else if (!strip && value.continuous) {
    value.stripScale = value.scaling === '4' ? Math.max(100, value.fixedScale) : 100;
    value.direction = value.pagedDirection ?? '1';
    value.scaling = value.pagedScaling ?? '3';
    value.fixedScale = value.pagedFixedScale ?? 150;
  }
  value.continuous = strip;
  value.dual = mode === 1;
  if (value.dual && value.direction === '2') value.direction = '1';
}

export function readerPreset(index: number, previous?: ReaderLayout): ReaderLayout {
  const value = previous ? copyReaderLayout(previous) : new ReaderLayout();
  switchReaderMode(value, index === 3 ? 2 : index === 1 ? 1 : 0);
  if (index === 0 || index === 2) value.direction = index === 2 ? '0' : '1';
  if (!previous && (index === 2 || index === 3)) value.start = '0';
  return value;
}

export function copyReaderLayout(value: ReaderLayout): ReaderLayout {
  return JSON.parse(JSON.stringify(value)) as ReaderLayout;
}

function integerIn(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

// Preferences and imported presets can predate the controls that consume them.
export function validReaderLayout(value: ReaderLayout): boolean {
  return !!value && typeof value.continuous === 'boolean' && typeof value.dual === 'boolean' &&
    typeof value.cover === 'boolean' && typeof value.offset === 'boolean' && typeof value.crop === 'boolean' &&
    typeof value.superResolution === 'boolean' && typeof value.hdr === 'boolean' &&
    integerIn(value.fixedScale, 50, 300) && integerIn(value.tapMode, 0, 4) &&
    integerIn(value.doubleTap, 0, 3) && integerIn(value.tapSize, 12, 42) &&
    integerIn(value.brightness, -60, 60) && integerIn(value.contrast, -80, 80) &&
    integerIn(value.exposure, -200, 200) && integerIn(value.sharpness, 0, 100) &&
    (value.pagedDirection === undefined || ['0', '1', '2'].includes(value.pagedDirection)) &&
    (value.pagedScaling === undefined || ['0', '1', '2', '3', '4'].includes(value.pagedScaling)) &&
    (value.pagedFixedScale === undefined || integerIn(value.pagedFixedScale, 50, 300)) &&
    (value.stripScale === undefined || integerIn(value.stripScale, 100, 300)) &&
    ['0', '1', '2'].includes(value.direction) && ['0', '1', '2', '3', '4'].includes(value.scaling) &&
    ['0', '1', '2', '3', '4'].includes(value.start) && ['0', '1', '2', '3'].includes(value.rotation) &&
    (!value.continuous || (value.direction === '2' && !value.dual)) &&
    (!value.dual || value.direction !== '2');
}

export function nextReaderBookKey(current: string, readingOrder: string[], available: string[]): string {
  // Downloads opened from outside the shelf have no active shelf selection.
  const order = readingOrder.includes(current) ? readingOrder : available;
  const position = order.indexOf(current);
  if (position < 0) return '';
  const ready = new Set<string>(available);
  for (let i = position + 1; i < order.length; i++) {
    if (order[i] !== current && ready.has(order[i])) return order[i];
  }
  return '';
}

export function passesReaderEnd(direction: string, dx: number, dy: number): boolean {
  const travel = direction === '2' ? -dy : direction === '1' ? dx : -dx;
  return travel >= 72 && travel > Math.abs(direction === '2' ? dx : dy);
}

export interface ReaderSpread {
  first: number;
  second: number;
}

// The reader can be a folded window or one pane in a split layout. Its own
// canvas determines placement, never the orientation reported by the device.
export function readerSpreadHorizontal(width: number, height: number): boolean {
  return width > 1 && height > 1 && width / height >= (width >= 600 ? 0.68 : 0.78);
}

export function readerSpreads(count: number, wide: boolean, cover: boolean, offset: boolean,
  aspect: Map<number, number>): ReaderSpread[] {
  const rows: ReaderSpread[] = [];
  let page = 0;
  const shift = offset ? 1 : 0;
  const single = cover ? 1 : 0;
  let anchor = single + shift;
  while (page < count) {
    // Reserve the pair before decoding. Otherwise a cold seek can never mount
    // the other page, and every ordinary image changes the Swiper indices.
    const landscape = (aspect.get(page) ?? 0) > 1;
    const nextLandscape = (aspect.get(page + 1) ?? 0) > 1;
    if (page > single && landscape !== ((aspect.get(page - 1) ?? 0) > 1)) anchor = page + shift;
    // Portrait pages stay paired across folds. A landscape illustration gets
    // the full width, or shares a tall screen with another such illustration.
    const pair = page >= anchor && page + 1 < count && (page - anchor) % 2 === 0 &&
      landscape === nextLandscape && !(wide && landscape);
    rows.push({ first: page, second: pair ? page + 1 : -1 });
    page += pair ? 2 : 1;
  }
  return rows;
}

export function readerSpreadIndex(rows: ReaderSpread[], page: number): number {
  let low = 0;
  let high = rows.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (rows[mid].first <= page) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return low;
}

// -1 previous, 0 controls, 1 next. Keep a central target even on compact screens.
export function readerTapCommand(position: number, mode: number, area: number, rtl: boolean): number {
  const edge = Math.min(0.42, Math.max(0.12, area / 100));
  if (mode === 4 || (position >= edge && position <= 1 - edge)) {
    return 0;
  }
  if (mode === 2 || mode === 3) {
    return mode === 2 ? 1 : -1;
  }
  return (position < edge ? -1 : 1) * (rtl !== (mode === 1) ? -1 : 1);
}

export class ReaderNote {
  page: number = 0;
  bookmark: boolean = false;
  favorite: boolean = false;
  text: string = '';
}
