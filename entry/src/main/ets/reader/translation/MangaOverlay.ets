import { MangaRegion } from './MangaRegions';
import { mangaLabels } from './MangaTypeset';

@Component
export struct MangaOverlay {
  @Prop @Watch('draw') regions: MangaRegion[] = [];
  @Prop @Watch('draw') aspect: number = 0;
  private canvas: CanvasRenderingContext2D = new CanvasRenderingContext2D(new RenderingContextSettings(true));

  private draw(): void {
    const ctx = this.canvas;
    const width = ctx.width;
    const height = ctx.height;
    ctx.clearRect(0, 0, width, height);
    const labels = mangaLabels(this.regions, this.aspect, width, height);
    // Paint every mask first so adjacent OCR boxes cannot erase earlier lettering.
    ctx.fillStyle = '#FFFFFF';
    for (const label of labels) {
      const box = label.mask;
      ctx.fillRect(box.x, box.y, box.width, box.height);
    }
    ctx.fillStyle = '#111111';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const label of labels) {
      ctx.font = `500 ${label.size.toFixed(3)}vp sans-serif`;
      for (const run of label.runs) {
        ctx.fillText(run.text, run.x, run.y, run.maxWidth);
      }
    }
  }

  build() {
    Canvas(this.canvas)
      .width('100%')
      .height('100%')
      .hitTestBehavior(HitTestMode.None)
      .onReady(() => this.draw())
  }
}
