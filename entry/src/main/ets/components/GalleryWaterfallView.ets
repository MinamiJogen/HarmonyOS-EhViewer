import { IMMERSIVE_CONTROL_MATERIAL } from '../styles/ImmersiveMaterials';
import { NativeGallerySummary } from '../ehviewer/EhNative';
import { feedbackTransition } from '../styles/Transitions';
import { GalleryPagerBar, PagerAction } from './GalleryPagerBar';
import { SystemLoadingBlock } from './SystemLoadingBlock';
import {
  WATERFALL_COLUMN_GAP,
  WATERFALL_ROW_GAP,
  WaterfallPinchHandler,
  waterfallCoverHeight,
  waterfallTemplate
} from './WaterfallLayout';

export type GalleryImageResolver = (item: NativeGallerySummary) => string;
export type GalleryCategoryColorResolver = (category: string) => string;
export type GalleryRatingFormatter = (rating: number) => string;
export type GalleryOpenHandler = (item: NativeGallerySummary) => void;
export type GalleryTransitionIdResolver = (item: NativeGallerySummary) => string;
export type GalleryRankLabelResolver = (item: NativeGallerySummary, index: number) => string;

@Component
export struct GalleryWaterfallView {
  @Prop items: NativeGallerySummary[] = [];
  @Prop emptyText: string = '';
  @Prop itemKeyPrefix: string = 'gallery';
  @Prop imageVersion: number = 0;
  @Prop contentWidth: number = 0;
  @Prop largeCards: boolean = false;
  @Prop badges: Record<string, string> = {};
  onPinch: WaterfallPinchHandler = (_event: GestureEvent, _flow: Scroller): void => {};
  private readonly flowScroller: Scroller = new Scroller();
  @Prop loading: boolean = false;
  @Prop loadingMessage: string = '';
  @Prop firstEnabled: boolean = false;
  @Prop prevEnabled: boolean = false;
  @Prop nextEnabled: boolean = false;
  @Prop lastEnabled: boolean = false;
  onFirst: PagerAction = (): void => {};
  onPrev: PagerAction = (): void => {};
  onNext: PagerAction = (): void => {};
  onLast: PagerAction = (): void => {};
  imageUrlForItem: GalleryImageResolver = (item: NativeGallerySummary): string => item.thumb;
  categoryColorForItem: GalleryCategoryColorResolver = (_category: string): string => '#607D8B';
  formatRatingValue: GalleryRatingFormatter = (rating: number): string => {
    return rating > 0 ? rating.toFixed(1) : '暂无';
  };
  transitionIdForItem: GalleryTransitionIdResolver = (_item: NativeGallerySummary): string => '';
  rankLabelForItem: GalleryRankLabelResolver = (_item: NativeGallerySummary, _index: number): string => '';
  onOpenItem: GalleryOpenHandler = (_item: NativeGallerySummary): void => {};

  @Builder
  private GalleryFooter(): void {
    Column() {
      if (this.loading) {
        SystemLoadingBlock({ message: this.loadingMessage, minHeight: 72 });
      } else {
        GalleryPagerBar({
          firstEnabled: this.firstEnabled,
          prevEnabled: this.prevEnabled,
          nextEnabled: this.nextEnabled,
          lastEnabled: this.lastEnabled,
          onFirst: this.onFirst,
          onPrev: this.onPrev,
          onNext: this.onNext,
          onLast: this.onLast
        });
      }
    }
    .width('100%');
  }

  private itemKey(item: NativeGallerySummary): string {
    return `${this.itemKeyPrefix}:${item.gid}:${item.token}`;
  }

  private resolvedImageUrl(item: NativeGallerySummary): string {
    this.imageVersion;
    return this.imageUrlForItem(item);
  }

  @Builder
  private GalleryCover(item: NativeGallerySummary): void {
    if (item.thumb.length > 0) {
      Image(this.resolvedImageUrl(item))
        .width('100%')
        .height(waterfallCoverHeight(item.pages, this.contentWidth, this.largeCards))
        .borderRadius(8)
        .clip(true)
        .objectFit(ImageFit.Cover)
        .geometryTransition(this.transitionIdForItem(item))
        .transition(TransitionEffect.OPACITY);
    } else {
      Column() {
        Text('无封面')
          .fontSize(12)
          .fontColor('#9A7D8A');
      }
      .width('100%')
      .height(waterfallCoverHeight(0, this.contentWidth, this.largeCards))
      .justifyContent(FlexAlign.Center)
      .backgroundColor('#F3E3EA')
      .borderRadius(8);
    }
  }

  @Builder
  private GalleryRankBadge(item: NativeGallerySummary, index: number): void {
    if (this.rankLabelForItem(item, index).length > 0) {
      Text(this.rankLabelForItem(item, index))
        .fontSize(11)
        .fontWeight(FontWeight.Bold)
        .fontColor('#FFFFFF')
        .padding({ left: 7, right: 7, top: 3, bottom: 3 })
        .backgroundColor('rgba(43,32,39,0.72)')
        .borderRadius(8)
        .margin({ left: 8, top: 8 });
    }
  }

  @Builder
  private GalleryCard(item: NativeGallerySummary, index: number): void {
    Stack({ alignContent: Alignment.TopStart }) {
      Column({ space: 8 }) {
        Stack({ alignContent: Alignment.BottomEnd }) {
          this.GalleryCover(item);
          if (this.badges[String(item.gid)]) {
            Text(this.badges[String(item.gid)])
              .fontSize(11).fontWeight(FontWeight.Medium).fontColor(Color.White)
              .padding({ left: 8, right: 8, top: 4, bottom: 4 })
              .backgroundColor('#B32B2027').borderRadius(12)
              .systemMaterial(IMMERSIVE_CONTROL_MATERIAL)
              .margin(6).maxLines(2).transition(feedbackTransition());
          }
        }.width('100%')

        Text(item.title.length > 0 ? item.title : `${item.gid}`)
          .fontSize(14)
          .fontWeight(FontWeight.Medium)
          .fontColor('#2B2027')
          .maxLines(2);
        if (item.titleJpn.length > 0 && item.titleJpn !== item.title) {
          Text(item.titleJpn)
            .fontSize(11)
            .fontColor('#7C6470')
            .maxLines(1);
        }

        Row({ space: 6 }) {
          Text(item.categoryLabel.toUpperCase())
            .fontSize(10)
            .fontColor('#FFFFFF')
            .padding({ left: 7, right: 7, top: 3, bottom: 3 })
            .backgroundColor(this.categoryColorForItem(item.categoryLabel))
            .borderRadius(9);
          Text(`${item.pages}P`)
            .fontSize(11)
            .fontColor('#7C6470');
        }

        Text(item.uploader.length > 0 ? item.uploader : '未知上传者')
          .fontSize(11)
          .fontColor('#7C6470')
          .maxLines(1);

        Row({ space: 6 }) {
          Text(`评分 ${this.formatRatingValue(item.rating)}`)
            .fontSize(10)
            .fontColor('#7C6470');
          Text(item.simpleLanguage.length > 0 ? item.simpleLanguage : '语言未知')
            .fontSize(10)
            .fontColor('#9A7D8A')
            .maxLines(1);
        }

        if (item.simpleTags.length > 0) {
          Text(item.simpleTags.slice(0, 4).join('  '))
            .fontSize(10)
            .fontColor('#7C6470')
            .maxLines(2);
        }

        Text(item.posted.length > 0 ? item.posted : '未知日期')
          .fontSize(10)
          .fontColor('#9A7D8A')
          .maxLines(1);
      }
      .width('100%')
      .padding(10)
      .alignItems(HorizontalAlign.Start);

      this.GalleryRankBadge(item, index);
    }
    .width('100%')
    .backgroundColor('#FFFFFF')
    .borderRadius(8)
    .onClick(() => {
      this.onOpenItem(item);
    });
  }

  build() {
    if (this.items.length === 0) {
      Column({ space: 12 }) {
        if (this.emptyText.length > 0) {
          Text(this.emptyText)
            .width('100%')
            .fontSize(13)
            .fontColor('#6F5964')
            .padding(12)
            .backgroundColor('#FFFFFF')
            .borderRadius(8)
            .transition(feedbackTransition());
        }
        this.GalleryFooter();
      }
      .width('100%');
    } else {
      WaterFlow({ scroller: this.flowScroller, footer: this.GalleryFooter }) {
        ForEach(this.items, (item: NativeGallerySummary, index: number) => {
          FlowItem() {
            this.GalleryCard(item, index);
          }
          .width('100%');
        }, (item: NativeGallerySummary) => this.itemKey(item));
      }
      .width('100%')
      .height(LayoutPolicy.fixAtIdealSize)
      .columnsTemplate(waterfallTemplate(this.contentWidth, this.largeCards))
      .columnsGap(WATERFALL_COLUMN_GAP)
      .rowsGap(WATERFALL_ROW_GAP)
      .enableScrollInteraction(false)
      .scrollBar(BarState.Off)
      .gesture(PinchGesture({ fingers: 2 })
        .onActionEnd((event: GestureEvent) => {
          this.onPinch(event, this.flowScroller);
        }));
    }
  }
}
