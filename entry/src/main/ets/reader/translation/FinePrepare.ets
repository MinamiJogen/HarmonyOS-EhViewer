import { fineAnchors } from './FineAnchors';
import { alignFineRegions } from './FineAlignment';
import { finePageCache } from './FinePageCache';
import { readFineLayer } from './FineRead';
import { FineLayout, loadMangaBackdrop, MangaBackdrop } from './MangaBackdrop';
import { MangaRegion } from './MangaRegions';

// Geometry is stored in uncropped page space. No change of zoom, crop,
// window size or reading direction can invalidate a finished patch.
export function fineLayerKey(page: string, uri: string, rows: MangaRegion[], language: string, tone: number[]): string {
  return page + '|' + uri + '|' + language + '|' + tone.join(',') + '|' + rows.map((row: MangaRegion) =>
    [row.x, row.y, row.width, row.height].join(',') + ',' + (row.kind ?? '') + ',' + row.text.length).join('/');
}

export async function prepareFinePage(page: string, uri: string, dir: string, rows: MangaRegion[],
  language: string, tone: number[], active: () => boolean): Promise<MangaBackdrop | undefined> {
  if (!active()) return undefined;
  // Overlap the local OCR lookup with decoding the page. Both foreground
  // and speculative jobs use this same code and the same original file.
  const pending = fineAnchors.load(page + '|' + uri, uri, dir, active, rows.length);
  const layout = async (aspect: number): Promise<FineLayout> => {
    const geometry = await pending ?? { boxes: [], kana: false };
    const anchors: number[] = [];
    for (const box of geometry.boxes) {
      anchors.push(box.x, box.y, box.width, box.height, box.glyphs ?? 0);
    }
    return { rows: alignFineRegions(rows, geometry, aspect, language), anchors };
  };
  return loadMangaBackdrop(uri, rows, active, tone, layout);
}

export async function readerFineLayer(page: string, uri: string, dir: string, rows: MangaRegion[],
  language: string, tone: number[], active: () => boolean): Promise<MangaBackdrop | undefined> {
  // The middle component only identifies the reader generation. Storage
  // follows the immutable job ID and physical page, even after reopening.
  const parts = page.split('/');
  if (parts.length === 3 && /^[a-f0-9-]{36}$/i.test(parts[0]) && /^[0-9]+$/.test(parts[2])) {
    const stored = await readFineLayer(dir, parts[0], Number(parts[2]), active);
    if (stored || !active()) return stored;
  }
  return prepareFinePage(page, uri, dir, rows, language, tone, active);
}

export function prefetchFinePage(page: string, uri: string, dir: string, rows: MangaRegion[],
  language: string, tone: number[], visible: () => boolean): void {
  if (!page || !uri.startsWith('file://') || !rows.length || !visible()) return;
  const key = fineLayerKey(page, uri, rows, language, tone);
  finePageCache.prefetch(key, (active: () => boolean) => readerFineLayer(page, uri, dir, rows, language, tone, active), visible);
}

export function clearFinePages(): void {
  finePageCache.clear();
}
