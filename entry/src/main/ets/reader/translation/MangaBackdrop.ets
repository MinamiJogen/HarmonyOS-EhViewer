import { taskpool } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { restoreMangaPixels } from './MangaInpaint';
import { MangaRegion } from './MangaRegions';

export interface MangaBackdrop {
  bitmap?: image.PixelMap;
  // Uncropped size after applying the decode budget, even without a patch.
  width?: number;
  height?: number;
  // A persisted full layer already includes the glyphs and their outlines.
  lettered?: boolean;
  styles: number[];
  positions?: number[];
  vertical?: boolean[];
}

export interface FineLayout {
  rows: MangaRegion[];
  anchors: number[];
}

interface BackdropPixels {
  buffer: ArrayBuffer;
  width: number;
  height: number;
}

const MAX_EDGE: number = 3072;
const MAX_PIXELS: number = 3500000;

function localPage(uri: string): boolean {
  // Validate escaped dot segments without decoding or rewriting a document grant.
  const check = uri.replace(/%(?:25)*2e/gi, '.');
  return /^file:\/\/(?:docs)?\/[^/]/.test(uri) &&
    !/(^|\/)\.{1,2}(\/|$|[?#])|[\\\x00-\x1f]|%(?:25)*(?:2f|5c|00)/i.test(check);
}

function backdropBoxes(regions: MangaRegion[]): number[] {
  // Both translation providers accept at most 256 regions per page. Never
  // silently drop an invalid box and shift the style indices that follow it.
  if (!regions.length || regions.length > 256) return [];
  const boxes: number[] = [];
  for (const r of regions) {
    if (!Number.isFinite(r.x) || !Number.isFinite(r.y) || !Number.isFinite(r.width) || !Number.isFinite(r.height) ||
      r.x < 0 || r.y < 0 || r.x >= 1 || r.y >= 1 || r.width <= 0 || r.height <= 0 ||
      r.x + r.width > 1 + Number.EPSILON || r.y + r.height > 1 + Number.EPSILON) return [];
    boxes.push(r.x, r.y, r.width, r.height);
  }
  return boxes;
}

function validSize(size: image.Size): boolean {
  return Number.isSafeInteger(size.width) && size.width > 0 && Number.isSafeInteger(size.height) && size.height > 0 &&
    Number.isSafeInteger(size.width * size.height);
}

async function readPage(uri: string, visible: () => boolean): Promise<BackdropPixels | undefined> {
  const privatePath = uri.startsWith('file:///');
  const mode = privatePath ? fileIo.OpenMode.READ_ONLY | fileIo.OpenMode.NOFOLLOW | fileIo.OpenMode.NONBLOCK :
    fileIo.OpenMode.READ_ONLY;
  const file = await fileIo.open(privatePath ? uri.substring(7) : uri, mode);
  let source: image.ImageSource | undefined;
  let bitmap: image.PixelMap | undefined;
  try {
    if (!visible()) return undefined;
    source = image.createImageSource(file.fd);
    if (await source.getFrameCount() !== 1 || !visible()) return undefined;
    const original = (await source.getImageInfo()).size;
    if (!validSize(original) || !visible()) return undefined;
    const scale = Math.min(1, MAX_EDGE / Math.max(original.width, original.height),
      Math.sqrt(MAX_PIXELS / (original.width * original.height)));
    const width = Math.floor(original.width * scale);
    const height = Math.floor(original.height * scale);
    if (!width || !height) return undefined;
    bitmap = await source.createPixelMap({
      desiredSize: { width, height }, desiredPixelFormat: image.PixelMapFormat.RGBA_8888
    });
    if (!visible()) return undefined;
    const info = await bitmap.getImageInfo();
    const size = info.size;
    if (!visible() || info.pixelFormat !== image.PixelMapFormat.RGBA_8888 || !validSize(size) ||
      Math.max(size.width, size.height) > MAX_EDGE || size.width * size.height > MAX_PIXELS) return undefined;
    const buffer = new ArrayBuffer(size.width * size.height * 4);
    await bitmap.readPixelsToBuffer(buffer);
    return { buffer, width: size.width, height: size.height };
  } finally {
    // Release the page before starting the worker or allocating its output.
    if (bitmap) {
      try { await bitmap.release(); } catch (_) {}
    }
    if (source) {
      try { await source.release(); } catch (_) {}
    }
    try { await fileIo.close(file); } catch (_) {}
  }
}

// Serialize memory-heavy work across readers. The tail holds no page result.
let backdropTail: Promise<void> = Promise.resolve();

export async function loadMangaBackdrop(uri: string, regions: MangaRegion[], visible: () => boolean,
  tone: number[] = [], resolve?: (aspect: number) => Promise<FineLayout>): Promise<MangaBackdrop | undefined> {
  let result: MangaBackdrop | undefined;
  const run = backdropTail.then(async (): Promise<void> => {
    if (!visible() || !localPage(uri)) return;
    const boxes = backdropBoxes(regions);
    if (!boxes.length) return;
    const pixels = await readPage(uri, visible);
    if (!pixels || !visible()) return;
    // TaskPool transfers the source buffer. Only numeric geometry and tone
    // settings travel with it. The reader owns only the transparent patch.
    const layout = resolve ? await resolve(pixels.width / pixels.height) : undefined;
    if (!visible()) return;
    const rows = layout?.rows ?? regions;
    const aligned = layout ? backdropBoxes(rows) : boxes;
    if (aligned.length !== boxes.length) return;
    const hints: number[] = [];
    const effects: boolean[] = [];
    if (rows.some((row: MangaRegion) => row.anchored !== undefined)) {
      for (const row of rows) {
        const fixed = row.kind === 'title' || row.kind === 'effect';
        effects.push(row.kind === 'effect' || (!row.kind && row.text.length <= 9));
        hints.push(fixed ? 0 : (row.anchored ? 1 : -1) * Math.max(1, Array.from(row.text).length));
      }
    }
    const task = new taskpool.Task(restoreMangaPixels, pixels.buffer, pixels.width, pixels.height, aligned, tone, hints,
      layout ? boxes : [], layout?.anchors ?? [], effects);
    const raw = await taskpool.execute(task) as ArrayBuffer;
    if (!visible() || !(raw instanceof ArrayBuffer)) return;
    const header = boxes.length * (hints.length ? 5 : 1); // style word, then optional four floats per box
    if (raw.byteLength !== header && raw.byteLength !== header + 4 * pixels.width * pixels.height) return;
    const words = new Uint32Array(raw, 0, regions.length);
    const styles: number[] = [];
    for (let i = 0; i < words.length; i++) styles.push(words[i]);
    const layer: MangaBackdrop = { styles, width: pixels.width, height: pixels.height };
    if (layout) layer.vertical = rows.map((row: MangaRegion, i: number) => !(styles[i] & 8) && !!row.vertical);
    if (hints.length) {
      const positions = Array.from(new Float32Array(raw, boxes.length, boxes.length));
      for (let i = 0; i < positions.length; i += 4) {
        if (!(positions[i] >= 0 && positions[i + 1] >= 0 && positions[i + 2] > 0 && positions[i + 3] > 0 &&
          positions[i] + positions[i + 2] <= 1.000001 && positions[i + 1] + positions[i + 3] <= 1.000001)) return;
      }
      layer.positions = positions;
    }
    if (raw.byteLength === header) {
      result = layer;
      return;
    }
    const format = image.PixelMapFormat.RGBA_8888;
    const bitmap = await image.createPixelMapUsingAllocator(raw.slice(header), {
      size: { width: pixels.width, height: pixels.height },
      srcPixelFormat: format, pixelFormat: format, alphaType: image.AlphaType.PREMUL
    }, image.AllocatorType.SHARE_MEMORY);
    try {
      if (visible()) {
        layer.bitmap = bitmap;
        result = layer;
      }
    } finally {
      if (!result) await bitmap.release();
    }
  });
  // A failed or stale repair leaves regular lettering available. Do not
  // propagate SDK errors containing local paths or poison subsequent pages.
  backdropTail = run.catch(() => {});
  await backdropTail;
  return result;
}
