import { MangaRegion } from './MangaRegions';
import { mangaLabels } from './MangaTypeset';
import { ReaderArtCrop, releaseReaderMap } from '../ReaderArt';
import { FineGeometry, alignFineRegions } from './FineAlignment';
import { distinctFineRegions } from './FineDuplicates';
import { fineAnchors } from './FineAnchors';
import { finePageCache } from './FinePageCache';
import { fineLayerKey, readerFineLayer } from './FinePrepare';
import { loadMangaBackdrop, MangaBackdrop } from './MangaBackdrop';

@Component
export struct MangaOverlay {
  @Prop @Watch('changePage') regions: MangaRegion[] = [];
  @Prop @Watch('draw') aspect: number = 0;
  @Prop @Watch('draw') crop?: ReaderArtCrop = undefined;
  @Prop @Watch('draw') fill: boolean = false;
  @Prop @Watch('changePage') language: string = '';
  @Prop @Watch('changePage') finePage: string = '';
  @Prop @Watch('changePage') sourceUri: string = '';
  @Prop @Watch('changePage') viewBrightness: number = 0;
  @Prop @Watch('changePage') viewContrast: number = 0;
  @Prop @Watch('changePage') viewExposure: number = 0;
  private anchors: FineGeometry = { boxes: [], kana: false };
  private backdrop?: MangaBackdrop = undefined;
  private heldKey: string = '';
  private preparedKey: string = '';
  private locating: boolean = false;
  private sequence: number = 0;
  private timer: number = -1;
  private mounted: boolean = false;
  private canvasReady: boolean = false;
  private canvas: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));

  aboutToAppear(): void {
    this.mounted = true;
    this.changePage();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.canvasReady = false;
    this.sequence++;
    clearTimeout(this.timer);
    this.preparedKey = '';
    this.dropBackdrop();
  }

  private dropBackdrop(): void {
    const old = this.backdrop;
    const lease = this.heldKey;
    this.heldKey = '';
    this.backdrop = undefined;
    // A previous frame may still have a drawImage command in flight.
    if (old && lease) setTimeout(() => { finePageCache.release(lease, old); }, 200);
    else if (old?.bitmap) {
      const bitmap = old.bitmap;
      setTimeout(() => { void releaseReaderMap(bitmap); }, 200);
    }
  }

  private changePage(): void {
    if (!this.mounted) return;
    const uri = this.sourceUri;
    const page = this.finePage;
    const language = this.language;
    const rows = this.regions;
    const key = page + '|' + uri;
    const tone = [this.viewBrightness, this.viewContrast, this.viewExposure];
    // Prop refreshes during panning and partial translations can repeat the
    // same geometry. Text, font size and cropping do not change the patch.
    const id = page ? fineLayerKey(page, uri, rows, language, tone) :
      key + '|' + tone.join(',') + '|' + rows.map((r: MangaRegion) =>
        [r.x, r.y, r.width, r.height].join(',')).join('/');
    if (this.preparedKey === id) {
      this.draw();
      return;
    }
    this.preparedKey = id;
    clearTimeout(this.timer);
    this.dropBackdrop();
    const ticket = ++this.sequence;
    this.anchors = { boxes: [], kana: false };
    const ready = page ? finePageCache.peek(id) : undefined;
    if (ready) {
      this.heldKey = id;
      this.backdrop = ready;
      this.locating = false;
      this.draw();
      return;
    }
    this.locating = !!page && rows.length > 0;
    this.draw();
    if (!this.regions.length || (!page && !uri.startsWith('file://'))) return;
    this.timer = setTimeout(async () => {
      const active = (): boolean => this.mounted && this.sequence === ticket && this.finePage + '|' + this.sourceUri === key;
      if (!active()) return;
      let backdrop: MangaBackdrop | undefined;
      if (page) {
        const dir = this.getUIContext().getHostContext()?.filesDir ?? '';
        backdrop = await finePageCache.acquire(id, (needed: () => boolean) =>
          readerFineLayer(page, uri, dir, rows, language, tone, needed), active);
        if (active() && !backdrop) this.anchors = fineAnchors.peek(key) ?? this.anchors;
      } else {
        backdrop = await loadMangaBackdrop(uri, rows, active, tone);
      }
      if (!active()) {
        if (page && backdrop) finePageCache.release(id, backdrop);
        else if (backdrop?.bitmap) void releaseReaderMap(backdrop.bitmap);
        return;
      }
      if (page && backdrop) this.heldKey = id;
      this.backdrop = backdrop;
      this.locating = false;
      this.draw();
    }, page ? 0 : 180);
  }

  private resolvedRegions(aspect: number): MangaRegion[] {
    if (!this.finePage) return this.regions;
    const originalAspect = this.crop ? aspect * this.crop.height / this.crop.width : aspect;
    const positions = this.backdrop?.positions;
    const vertical = this.backdrop?.vertical;
    if (positions && vertical && positions.length === this.regions.length * 4 && vertical.length === this.regions.length) {
      return this.regions.map((row: MangaRegion, i: number): MangaRegion => {
        return { x: positions[i * 4], y: positions[i * 4 + 1], width: positions[i * 4 + 2], height: positions[i * 4 + 3],
          text: row.text, kind: row.kind, vertical: vertical[i], anchored: !!((this.backdrop?.styles[i] ?? 0) & 16) };
      });
    }
    return alignFineRegions(this.regions, this.anchors, originalAspect, this.language);
  }

  private draw(): void {
    if (!this.mounted || !this.canvasReady) return;
    const ctx = this.canvas;
    const width = ctx.width;
    const height = ctx.height;
    if (!(width > 0 && height > 0)) return;
    ctx.clearRect(0, 0, width, height);
    // Paint the corrected text and its repair in one frame. Don't flash
    // model coordinates over a different panel while local OCR is pending.
    if (this.locating) return;
    const aspect = this.fill ? width / height : this.aspect;
    const bitmap = this.backdrop?.bitmap;
    let styles = this.backdrop?.styles;
    if (bitmap) {
      // Clip the full-page layer to the same ImageFit.Contain rect as the
      // reader. Use only destination vp, including for asymmetric crops.
      const w = Math.min(width, height * aspect);
      const h = Math.min(height, width / aspect);
      const x = (width - w) / 2;
      const y = (height - h) / 2;
      const pageW = w / (this.crop?.width ?? 1);
      const pageH = h / (this.crop?.height ?? 1);
      ctx.save();
      try {
        ctx.beginPath();
        ctx.rect(x, y, w, h);
        ctx.clip();
        if (this.backdrop?.lettered && (this.viewBrightness || this.viewContrast || this.viewExposure)) {
          // Apply the same SDR transform as the page to the transparent
          // layer without re-rendering the book for each reader setting.
          const slope = 1 + this.viewContrast / 100;
          const gain = Math.pow(2, this.viewExposure / 100) * slope;
          const bias = (this.viewBrightness * 1.5 + (1 - slope) * 127.5) / 255;
          ctx.filter = bias > 0 ? 'contrast(' + gain / (gain + 2 * bias) + ') brightness(' + (gain + 2 * bias) + ')' :
            'brightness(' + gain / (1 - 2 * bias) + ') contrast(' + (1 - 2 * bias) + ')';
        }
        ctx.drawImage(bitmap, x - (this.crop?.left ?? 0) * pageW, y - (this.crop?.top ?? 0) * pageH, pageW, pageH);
        if (this.backdrop?.lettered) return;
      } catch (_) {
        styles = undefined;
      } finally {
        ctx.restore();
      }
    }
    const rows = this.resolvedRegions(aspect);
    const labels = mangaLabels(this.finePage ? distinctFineRegions(rows) : rows, aspect, width, height, this.crop);
    if (!labels.length) return;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    // Leave the image visible while waiting, on busy art or when reading
    // fails. Outline only the glyphs, never the enclosing rectangle.
    for (const label of labels) {
      const style = styles?.[label.sourceIndex] ?? 0;
      if ((style & 2) !== 0) continue;
      ctx.font = `${this.finePage ? 400 : 500} ${label.size.toFixed(3)}vp sans-serif`;
      ctx.strokeStyle = (style & 1) ? '#171717' : '#FFFFFF';
      ctx.lineWidth = this.finePage ? Math.max(0.45, label.size * 0.12) : Math.max(1, label.size * 0.29);
      for (const run of label.runs) ctx.strokeText(run.text, run.x, run.y, run.maxWidth);
    }
    for (const label of labels) {
      const style = styles?.[label.sourceIndex] ?? 0;
      ctx.fillStyle = (style & 1) ? '#FAFAFA' : '#151515';
      ctx.font = `${this.finePage ? 400 : 500} ${label.size.toFixed(3)}vp sans-serif`;
      for (const run of label.runs) ctx.fillText(run.text, run.x, run.y, run.maxWidth);
    }
  }

  build() {
    Canvas(this.canvas)
      .width('100%')
      .height('100%')
      .hitTestBehavior(HitTestMode.None)
      .onReady(() => {
        this.canvasReady = true;
        this.draw();
      })
  }
}
