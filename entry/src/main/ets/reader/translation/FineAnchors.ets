import { fileIo } from '@kit.CoreFileKit';
import { mangaCacheRoot, mangaImageKey, readMangaCache } from './MangaCache';
import { FineGeometry, fineGeometry } from './FineAlignment';
import { recognizeFineAnchors } from './MangaOcr';

// Bound both OCR concurrency (spreads and strips) and the lifetime of the
// coordinates. No image, OCR text or translation is kept in this cache.
class FineAnchorCache {
  private readonly cache: Map<string, FineGeometry> = new Map();
  private queue: Promise<void> = Promise.resolve();

  peek(key: string): FineGeometry | undefined {
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key, hit);
    }
    return hit;
  }

  async load(key: string, uri: string, dir: string, visible: () => boolean,
    expected: number = 0): Promise<FineGeometry | undefined> {
    if (!key || !visible() || !/^file:\/\/(?:docs)?\/[^/]/.test(uri) || uri.includes('\0') ||
      uri.split('/').includes('..')) return undefined;
    const pending = this.queue;
    let release: () => void = (): void => {};
    this.queue = new Promise<void>((resolve) => { release = resolve; });
    try {
      await pending;
      if (!visible()) return undefined;
      const hit = this.peek(key);
      if (hit) return hit;
      let geometry: FineGeometry | undefined;
      const root = mangaCacheRoot(dir);
      try {
        if (root && fileIo.accessSync(root)) {
          const hash = await mangaImageKey(uri);
          if (!visible()) return undefined;
          if (hash) {
            const page = await readMangaCache(dir, hash);
            if (page.regions.length && !page.partial) geometry = fineGeometry(page.regions);
          }
        }
      } catch (_) {}
      if (!visible()) return undefined;
      if (!geometry || geometry.boxes.length < expected) {
        // Offline translation filters single glyphs and already translated
        // text. A full cache can therefore still be missing a short balloon.
        try {
          const fresh = fineGeometry(await recognizeFineAnchors(uri));
          if (!geometry || fresh.boxes.length >= geometry.boxes.length) geometry = fresh;
        } catch (_) {
          if (!geometry) return undefined;
        }
      }
      if (!visible()) return undefined;
      if (this.cache.size >= 24) this.cache.delete(this.cache.keys().next().value as string);
      this.cache.set(key, geometry);
      return geometry;
    } catch (_) {
      // Alignment is optional. Keep the model's original geometry on failure.
      return undefined;
    } finally {
      release();
    }
  }
}

export const fineAnchors = new FineAnchorCache();
