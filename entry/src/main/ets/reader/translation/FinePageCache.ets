import { releaseReaderMap } from '../ReaderArt';
import { MangaBackdrop } from './MangaBackdrop';

type StillNeeded = () => boolean;
type BuildLayer = (active: StillNeeded) => Promise<MangaBackdrop | undefined>;
type ReceiveLayer = (value: MangaBackdrop | undefined) => void;

interface LayerRequest {
  visible: StillNeeded;
  receive?: ReceiveLayer;
}

interface LayerWork {
  key: string;
  build: BuildLayer;
  requests: LayerRequest[];
}

interface LayerEntry {
  key: string;
  layer: MangaBackdrop;
  bytes: number;
  users: number;
  retired: boolean;
}

const MAX_LAYERS: number = 6;
// Room for a full-size displayed page plus two ahead and one behind.
const MAX_BYTES: number = 56 * 1024 * 1024;

function layerBytes(layer: MangaBackdrop): number {
  const metadata = (layer.styles.length + (layer.positions?.length ?? 0) + (layer.vertical?.length ?? 0)) * 8;
  if (!layer.bitmap) return metadata;
  try {
    const bytes = layer.bitmap.getPixelBytesNumber();
    if (Number.isSafeInteger(bytes) && bytes > 0) return metadata + bytes;
  } catch (_) {}
  // Match the maximum RGBA decode size if the driver cannot report it.
  return metadata + 3500000 * 4;
}

function needed(visible: StillNeeded): boolean {
  try { return visible(); } catch (_) { return false; }
}

// The cache owns the PixelMaps. Each successful peek/acquire pins a layer
// until the corresponding canvas has finished drawing its last frame.
class FinePageCache {
  private layers: LayerEntry[] = [];
  private queue: LayerWork[] = [];
  private running?: LayerWork = undefined;
  private scheduled: boolean = false;

  peek(key: string): MangaBackdrop | undefined {
    const index = this.layers.findIndex((item: LayerEntry) => !item.retired && item.key === key);
    if (index < 0) return undefined;
    const layer = this.layers.splice(index, 1)[0];
    layer.users++;
    this.layers.push(layer);
    return layer.layer;
  }

  acquire(key: string, build: BuildLayer, visible: StillNeeded): Promise<MangaBackdrop | undefined> {
    if (!key || !needed(visible)) return Promise.resolve(undefined);
    const hit = this.peek(key);
    if (hit) return Promise.resolve(hit);
    return new Promise<MangaBackdrop | undefined>((resolve) => {
      this.enqueue(key, build, { visible, receive: resolve });
    });
  }

  prefetch(key: string, build: BuildLayer, visible: StillNeeded): void {
    if (!key || !needed(visible) ||
      this.layers.some((item: LayerEntry) => !item.retired && item.key === key)) return;
    this.enqueue(key, build, { visible });
  }

  release(key: string, result: MangaBackdrop): void {
    const item = this.layers.find((entry: LayerEntry) => entry.key === key && entry.layer === result);
    if (!item || item.users < 1) return;
    item.users--;
    if (!item.users) this.trim();
  }

  clear(): void {
    // A reader can be closed while an old canvas still owns a layer. Keep
    // those leases valid, but do not hand them to a newly opened reader.
    for (const item of this.layers) item.retired = true;
    this.trim();
    for (const work of this.queue) this.cancel(work);
    this.queue = [];
    if (this.running) this.cancel(this.running);
  }

  private trim(): void {
    let bytes = this.layers.reduce((sum: number, item: LayerEntry) => sum + item.bytes, 0);
    for (let i = 0; i < this.layers.length;) {
      const item = this.layers[i];
      if (!item.users && (item.retired || bytes > MAX_BYTES || this.layers.length > MAX_LAYERS)) {
        this.layers.splice(i, 1);
        bytes -= item.bytes;
        if (item.layer.bitmap) void releaseReaderMap(item.layer.bitmap);
      } else i++;
    }
  }

  private cancel(work: LayerWork): void {
    for (const request of work.requests) request.receive?.(undefined);
    work.requests = [];
  }

  private enqueue(key: string, build: BuildLayer, request: LayerRequest): void {
    const current = this.running;
    if (current && current.key === key && current.requests.length) {
      current.requests.push(request);
      return;
    }
    const queued = this.queue.find((item: LayerWork) => item.key === key);
    if (queued) {
      queued.requests.push(request);
      if (request.receive) queued.build = build;
      return;
    }
    this.queue.push({ key, build, requests: [request] });
    // A rapid swipe may enqueue many speculative pages while OCR is busy.
    // Discard the oldest prefetch before it retains a distant reader slot.
    if (this.queue.length > MAX_LAYERS) {
      this.queue = this.queue.filter((item: LayerWork) => {
        if (item.requests.some((r: LayerRequest) => needed(r.visible))) return true;
        this.cancel(item);
        return false;
      });
    }
    if (this.queue.length > MAX_LAYERS) {
      const cold = this.queue.findIndex((item: LayerWork) => !item.requests.some((r: LayerRequest) => !!r.receive));
      if (cold >= 0) this.queue.splice(cold, 1);
    }
    if (!this.running && !this.scheduled) {
      this.scheduled = true;
      void Promise.resolve().then(() => this.drain());
    }
  }

  private async drain(): Promise<void> {
    this.scheduled = false;
    // One expensive decode at a time. A foreground request promotes a queued
    // prefetch or joins one already running without restarting the worker.
    while (this.queue.length) {
      const front = this.queue.findIndex((item: LayerWork) =>
        item.requests.some((r: LayerRequest) => !!r.receive && needed(r.visible)));
      const work = this.queue.splice(Math.max(0, front), 1)[0];
      this.running = work;
      const active = (): boolean => {
        if (work.requests.some((r: LayerRequest) => needed(r.visible))) return true;
        // Never join a build after it has already observed cancellation.
        this.cancel(work);
        return false;
      };
      let layer: MangaBackdrop | undefined;
      try {
        if (active()) layer = await work.build(active);
      } catch (_) {}
      if (layer && (layer.styles.length || (layer.lettered && layer.bitmap)) && active()) {
        const item: LayerEntry = { key: work.key, layer, bytes: layerBytes(layer), users: 0, retired: false };
        this.layers.push(item);
        for (const request of work.requests) {
          if (!request.receive) continue;
          if (needed(request.visible)) {
            item.users++;
            request.receive(layer);
          } else request.receive(undefined);
        }
        this.trim();
      } else {
        if (layer?.bitmap) void releaseReaderMap(layer.bitmap);
        this.cancel(work);
      }
      this.running = undefined;
    }
  }
}

export const finePageCache = new FinePageCache();
