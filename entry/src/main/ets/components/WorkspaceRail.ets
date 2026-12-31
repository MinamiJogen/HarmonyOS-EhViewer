import { NativeGallerySummary } from '../ehviewer/EhNative';
import { contentAppearTransition, feedbackTransition } from '../styles/Transitions';

export class WorkspacePagination {
  next: string;
  loading: boolean;
  failed: boolean;

  constructor(current: string = '', next: string = '', loading: boolean = false, error: string = '') {
    this.next = next === current ? '' : next;
    this.loading = loading;
    this.failed = !!this.next && !loading && !!error;
  }
}

@Component
export struct WorkspaceRail {
  @Prop items: NativeGallerySummary[] = [];
  @Prop selected: number = 0;
  @Prop @Watch('schedulePrefetch') page: WorkspacePagination = new WorkspacePagination();
  @Prop imageVersion: number = 0;
  @Prop topInset: number = 0;
  @Prop bottomInset: number = 0;
  scroller: Scroller = new Scroller();
  onOpen: (item: NativeGallerySummary) => void = (_item: NativeGallerySummary): void => {};
  onLoadMore: (next: string) => void = (_next: string): void => {};
  resolveCover: (uri: string) => string = (uri: string): string => uri;
  private lastVisible: number = -1;
  private lookAhead: number = 4;
  private requested: Set<string> = new Set<string>();
  private prefetchTimer: number = -1;

  aboutToDisappear(): void {
    clearTimeout(this.prefetchTimer);
    this.prefetchTimer = -1;
  }

  private visibleRange(start: number, end: number): void {
    if (start < 0 || end < start) return;
    this.lastVisible = end;
    this.lookAhead = Math.max(4, Math.min(12, end - start + 1));
    this.schedulePrefetch();
  }

  private schedulePrefetch(): void {
    if (this.prefetchTimer >= 0 || this.lastVisible < 0) return;
    // Parent props and the visible range may change together on a fold or
    // after appending a page. Recheck the final values outside layout.
    this.prefetchTimer = setTimeout((): void => {
      this.prefetchTimer = -1;
      if (!this.page.next || this.page.loading || this.page.failed || this.requested.has(this.page.next) ||
        !this.items.length || this.items.length - 1 - this.lastVisible > this.lookAhead) return;
      this.requested.add(this.page.next);
      this.onLoadMore(this.page.next);
    }, 0);
  }

  private selectedIndex(): number {
    return Math.max(0, this.items.findIndex((item: NativeGallerySummary) => item.gid === this.selected));
  }

  private cover(uri: string): string {
    this.imageVersion;
    return this.resolveCover(uri);
  }

  @Builder
  private Card(item: NativeGallerySummary): void {
    Row({ space: 10 }) {
      if (item.thumb) {
        Image(this.cover(item.thumb))
          .width(50).height(70).objectFit(ImageFit.Cover)
          .borderRadius(10).clip(true).draggable(false)
          .transition(feedbackTransition());
      }
      Column({ space: 6 }) {
        Text(item.title || item.titleJpn || String(item.gid))
          .fontWeight(item.gid === this.selected ? FontWeight.Bold : FontWeight.Medium)
          .fontColor($r('sys.color.font_primary')).fontSize(14)
          .maxLines(3).textOverflow({ overflow: TextOverflow.Ellipsis });
        Row({ space: 6 }) {
          if (item.gid === this.selected) {
            Circle().width(6).height(6).fill('#C86B8C').transition(feedbackTransition());
          }
          Text(item.pages > 0 ? String(item.pages) + ' 页' : item.categoryLabel)
            .fontSize(11).fontColor($r('sys.color.font_secondary')).maxLines(1);
          Text(item.uploader)
            .layoutWeight(1).maxLines(1).fontSize(11).fontColor($r('sys.color.font_secondary'))
            .textOverflow({ overflow: TextOverflow.Ellipsis });
        }.width('100%');
      }
      .layoutWeight(1).alignItems(HorizontalAlign.Start);
    }
    .width('100%').height(92).padding(10)
    .borderRadius(18)
    .backgroundColor(item.gid === this.selected ? 'rgba(200,107,140,0.16)' : Color.Transparent)
    .animation({ duration: 210, curve: Curve.EaseOut })
    .focusable(true)
    .accessibilityText(item.gid === this.selected ? '当前画廊，' + item.title : item.title)
    .onClick((): void => {
      if (item.gid !== this.selected) {
        this.onOpen(item);
      }
    });
  }

  build() {
    List({ scroller: this.scroller, space: 4, initialIndex: Math.max(0, this.selectedIndex() - 1) }) {
      Repeat<NativeGallerySummary>(this.items)
        .each((entry: RepeatItem<NativeGallerySummary>): void => {
          ListItem() {
            this.Card(entry.item);
          }
        })
        .key((item: NativeGallerySummary): string => item.detailUrl + ':' + String(item.gid))
        .virtualScroll();
      if (this.page.loading) {
        ListItem() {
          Row() {
            LoadingProgress().width(22).height(22).color('#C86B8C').accessibilityText('正在加载下一页');
          }.height(44).width('100%').justifyContent(FlexAlign.Center);
        }
      } else if (this.page.failed) {
        ListItem() {
          Button('加载失败，点击重试')
            .fontColor('#B64970').fontSize(14).height(44).width('100%')
            .backgroundColor(Color.Transparent)
            .onClick((): void => this.onLoadMore(this.page.next));
        }
      }
    }
    .width('100%').height('100%').padding({ left: 8, right: 2 })
    .contentStartOffset(this.topInset).contentEndOffset(this.bottomInset)
    .cachedCount(4).edgeEffect(EdgeEffect.Spring).scrollBar(BarState.Off)
    .onScrollIndex((start: number, end: number) => this.visibleRange(start, end))
    .transition(contentAppearTransition());
  }
}
