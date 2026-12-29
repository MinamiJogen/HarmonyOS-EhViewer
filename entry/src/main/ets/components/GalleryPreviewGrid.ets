import { NativeGalleryPreview } from '../ehviewer/EhNative';
import {
  PREVIEW_GAP, PreviewCell, PreviewRow, PreviewSize, previewRowHeight, previewRows, previewRowWidth
} from './PreviewLayout';

@Component
export struct GalleryPreviewGrid {
  @Prop items: NativeGalleryPreview[] = [];
  @Prop initialWidth: number = 0;
  @Prop transitionPrefix: string = '';
  @Prop imageVersion: number = 0;
  imageUrlFor: (url: string) => string = (url: string): string => url;
  onOpenPage: (url: string) => void = (_url: string): void => {};
  @State private contentWidth: number = 0;
  @State private measured: Map<string, PreviewSize> = new Map();

  private imageSource(item: NativeGalleryPreview): string {
    this.imageVersion;
    return this.imageUrlFor(item.thumbUrl);
  }

  private rememberSize(cell: PreviewCell, width: number, height: number): void {
    if (!(width > 0 && height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) {
      return;
    }
    const item = cell.item;
    if (!cell.sprite && width / height === cell.ratio) {
      return;
    }
    if (cell.sprite && width === cell.sprite.width && height === cell.sprite.height) {
      return;
    }
    const old = this.measured.get(item.thumbUrl);
    if (!old || old.width !== width || old.height !== height) {
      this.measured.set(item.thumbUrl, { width, height });
    }
  }

  private rowHeight(row: PreviewRow): number {
    // Read the live width even when a resize preserves the same ForEach keys.
    return previewRowHeight(row, this.contentWidth || this.initialWidth);
  }

  @Builder
  private SpriteTile(cell: PreviewCell, sheet: PreviewSize): void {
    Image(this.imageSource(cell.item))
      .width(`${100 * sheet.width / cell.item.thumbWidth}%`)
      .height(`${100 * sheet.height / cell.item.thumbHeight}%`)
      .objectFit(ImageFit.Fill)
      .position({
        x: `${-100 * cell.item.thumbOffsetX / cell.item.thumbWidth}%`,
        y: `${-100 * cell.item.thumbOffsetY / cell.item.thumbHeight}%`
      })
      .onComplete((event) => {
        if (event) {
          this.rememberSize(cell, event.width, event.height);
        }
      });
  }

  @Builder
  private PreviewThumb(cell: PreviewCell, row: PreviewRow): void {
    Stack({ alignContent: cell.sprite ? Alignment.TopStart : Alignment.Center }) {
      if (cell.item.thumbUrl.length === 0) {
        Text(cell.item.pageLabel)
          .fontSize(12)
          .fontColor('#9A7D8A');
      } else if (cell.sprite) {
        this.SpriteTile(cell, cell.sprite);
      } else {
        Image(this.imageSource(cell.item))
          .width('100%')
          .height('100%')
          .objectFit(ImageFit.Contain)
          .onComplete((event) => {
            if (event) {
              this.rememberSize(cell, event.width, event.height);
            }
          });
      }
    }
    .width(this.rowHeight(row) * cell.ratio)
    .height(this.rowHeight(row))
    .clip(true)
    .borderRadius(6)
    .geometryTransition(this.transitionPrefix + cell.item.pageUrl);
  }

  build() {
    Column({ space: PREVIEW_GAP }) {
      ForEach(previewRows(this.items, this.contentWidth || this.initialWidth, this.measured), (row: PreviewRow) => {
        Row({ space: PREVIEW_GAP }) {
          ForEach(row.cells, (cell: PreviewCell) => {
            Column({ space: 6 }) {
              this.PreviewThumb(cell, row);
              Text(`第 ${cell.item.pageLabel} 页`)
                .fontSize(11)
                .fontColor('#6F5964')
                .maxLines(1);
            }
            .layoutWeight(cell.span)
            .alignItems(HorizontalAlign.Center)
            .onClick(() => {
              this.onOpenPage(cell.item.pageUrl);
            });
          }, (cell: PreviewCell) => cell.item.pageUrl);
        }
        .width(previewRowWidth(row, this.contentWidth || this.initialWidth));
      }, (row: PreviewRow) => row.key);
    }
    .width('100%')
    .alignItems(HorizontalAlign.Start)
    .onSizeChange((_oldSize: SizeOptions, size: SizeOptions) => {
      const width = Number.parseFloat(`${size.width}`);
      if (Number.isFinite(width) && width > 0 && Math.abs(width - this.contentWidth) >= 0.5) {
        this.contentWidth = width;
      }
    });
  }
}
