import { ReaderResolvedPage } from '../../reader/ReaderPreloader';
import { FrameCallback } from '@kit.ArkUI';
import { ReaderZoom } from '../../reader/ReaderZoom';
import { MangaOverlay } from '../../reader/translation/MangaOverlay';
import { MangaPage } from '../../reader/translation/MangaSession';
import { IMMERSIVE_TOOLBAR_MATERIAL } from '../../styles/ImmersiveMaterials';

export type ReaderAreaChangeHandler = (oldValue: Area, newValue: Area) => void;
export type ReaderSwiperIndexChangeHandler = (index: number) => void;
export type ReaderPageTapHandler = (x: number, y: number) => void;
export type ReaderPageResolveHandler = (page: ReaderVirtualPage) => Promise<ReaderResolvedPage>;
export type ReaderPageImageStateHandler = (page: ReaderVirtualPage, imageUrl: string) => void;

export interface ReaderVirtualPage {
  pageIndex: number;
  generation: number;
}

// URLs and labels may arrive long after the slot is built. Only the logical
// order, page count or an explicit source change can invalidate Swiper items.
export class ReaderPageDataSource implements IDataSource {
  private listeners: DataChangeListener[] = [];
  private count: number = 0;
  private reversed: boolean = false;
  private generation: number = 0;
  private notifyPending: boolean = false;

  public reload(count: number, reversed: boolean, generation: number): void {
    if (this.count === count && this.reversed === reversed && this.generation === generation) {
      return;
    }
    this.count = count;
    this.reversed = reversed;
    this.generation = generation;
    this.notifyDataReloaded();
  }

  public totalCount(): number {
    return this.count;
  }

  public getData(index: number): ReaderVirtualPage {
    return {
      pageIndex: this.reversed ? this.count - 1 - index : index,
      generation: this.generation
    };
  }

  public registerDataChangeListener(listener: DataChangeListener): void {
    if (this.listeners.indexOf(listener) < 0) {
      this.listeners.push(listener);
    }
  }

  public unregisterDataChangeListener(listener: DataChangeListener): void {
    this.listeners = this.listeners.filter((item: DataChangeListener) => item !== listener);
  }

  private notifyDataReloaded(): void {
    if (this.listeners.length === 0 || this.notifyPending) {
      return;
    }
    this.notifyPending = true;
    setTimeout(() => {
      this.notifyPending = false;
      for (const listener of this.listeners) {
        listener.onDataReloaded();
      }
    }, 0);
  }
}

const EMPTY_READER_VIRTUAL_PAGE: ReaderVirtualPage = {
  pageIndex: 0,
  generation: 0
};

const READER_IMAGE_RENDER_RETRY_LIMIT: number = 2;
const READER_IMAGE_RENDER_RETRY_DELAY_MS: number = 360;
const READER_CHROME_ANIMATION_DURATION_MS: number = 240;
const READER_CHROME_SLIDE_DISTANCE: number = 24;

class ReaderChromeFrameCallback extends FrameCallback {
  private action: () => void;

  constructor(action: () => void) {
    super();
    this.action = action;
  }

  onFrame(_frameTimeInNano: number): void {
    this.action();
  }
}

function readerErrorMessage(error: Object | string | undefined, fallback: string): string {
  const raw = `${error}`.replace('Error: ', '').trim();
  const lower = raw.toLowerCase();
  if (raw.length === 0 ||
    lower === 'undefined' ||
    lower === 'null' ||
    lower === 'object' ||
    lower === 'object object' ||
    lower === '[object object]') {
    return fallback;
  }
  return raw;
}

@Component
export struct ReaderSwiperView {
  controller: SwiperController = new SwiperController();
  dataSource: ReaderPageDataSource = new ReaderPageDataSource();
  @Prop @Watch('clearZoom') currentIndex: number = 0;
  @State private zoomedPage: string = '';
  @Prop cachedCount: number = 2;
  @Prop vertical: boolean = false;
  @Prop itemSpace: number = 0;
  @Prop fitContain: boolean = true;
  @Prop translation: MangaPage = new MangaPage();

  onIndexChange: ReaderSwiperIndexChangeHandler = (_index: number): void => {};
  onPageTap: ReaderPageTapHandler = (_x: number, _y: number): void => {};
  onResolvePage: ReaderPageResolveHandler = async (_page: ReaderVirtualPage): Promise<ReaderResolvedPage> => {
    throw new Error('阅读器尚未初始化');
  };
  onPageImageReady: ReaderPageImageStateHandler = (_page: ReaderVirtualPage, _imageUrl: string): void => {};
  onPageImageError: ReaderPageImageStateHandler = (_page: ReaderVirtualPage, _imageUrl: string): void => {};

  private clearZoom(): void {
    this.zoomedPage = '';
  }

  build() {
    Swiper(this.controller) {
      LazyForEach(this.dataSource, (item: ReaderVirtualPage) => {
        ReaderImagePage({
          page: item,
          selected: item.pageIndex === this.dataSource.getData(this.currentIndex).pageIndex,
          zoomedPage: $zoomedPage,
          fitContain: this.fitContain,
          translation: this.translation,
          onPageTap: this.onPageTap,
          onResolvePage: this.onResolvePage,
          onPageImageReady: this.onPageImageReady,
          onPageImageError: this.onPageImageError
        });
      }, (item: ReaderVirtualPage) => `${item.pageIndex}:${item.generation}`);
    }
    .width('100%')
    .height('100%')
    .index(this.currentIndex)
    .cachedCount(this.cachedCount)
    .vertical(this.vertical)
    .itemSpace(this.itemSpace)
    .indicator(false)
    .loop(false)
    .disableSwipe(this.zoomedPage.length > 0)
    .onGestureJudgeBegin((info: GestureInfo, event: BaseGestureEvent) => {
      // Block two-finger swipes even before a pinch has passed its threshold.
      return info.type === GestureControl.GestureType.PAN_GESTURE &&
        (event.fingerInfos ?? event.fingerList).length > 1 ?
        GestureJudgeResult.REJECT : GestureJudgeResult.CONTINUE;
    })
    .duration(180)
    .effectMode(EdgeEffect.Spring)
    .onChange((index: number) => {
      this.onIndexChange(index);
    });
  }
}

@Component
struct ReaderImagePage {
  page: ReaderVirtualPage = EMPTY_READER_VIRTUAL_PAGE;
  @Prop @Watch('onSelectionChanged') selected: boolean = false;
  @Prop @Watch('updateFit') fitContain: boolean = true;
  @Prop translation: MangaPage = new MangaPage();
  @Link @Watch('resetInactiveZoom') zoomedPage: string;
  @State private zoom: ReaderZoom = new ReaderZoom();
  onPageTap: ReaderPageTapHandler = (_x: number, _y: number): void => {};
  onResolvePage: ReaderPageResolveHandler = async (_page: ReaderVirtualPage): Promise<ReaderResolvedPage> => {
    throw new Error('阅读器尚未初始化');
  };
  onPageImageReady: ReaderPageImageStateHandler = (_page: ReaderVirtualPage, _imageUrl: string): void => {};
  onPageImageError: ReaderPageImageStateHandler = (_page: ReaderVirtualPage, _imageUrl: string): void => {};

  @State private pageLabel: string = '';
  @State private imageUrl: string = '';
  @State private progress: number = 0;
  @State private loading: boolean = true;
  @State private imageReady: boolean = false;
  @State private error: string = '';

  private activeKey: string = '';
  private loadGeneration: number = 0;
  private progressTimerId: number = -1;
  private renderRetryCount: number = 0;
  private renderRetryTimerId: number = -1;
  private lastFailureReason: string = '';

  aboutToAppear(): void {
    this.zoom.setFit(this.fitContain);
    this.startLoad(true);
  }

  aboutToDisappear(): void {
    this.loadGeneration++;
    if (!this.imageReady) {
      this.activeKey = '';
    }
    this.stopProgressTicker();
    this.stopRenderRetryTimer();
  }

  private onSelectionChanged(): void {
    // A failed adjacent preload may have recovered since the component
    // mounted. Join it on selection without resetting a loaded image.
    if (this.selected && !this.loading && !this.imageReady) {
      this.activeKey = '';
      this.startLoad(true);
    }
  }

  private resetInactiveZoom(): void {
    if (this.zoomedPage !== this.pageKey() && this.zoom.isZoomed()) {
      this.zoom.reset();
    }
  }

  private releaseZoom(): void {
    if (this.zoomedPage === this.pageKey()) {
      this.zoomedPage = '';
    }
  }

  private updateFit(): void {
    this.zoom.setFit(this.fitContain);
    this.releaseZoom();
  }

  private recordImageSize(width: number, height: number): void {
    this.zoom.setImage(width, height);
    this.releaseIfUnzoomed();
  }

  private handleTap(event: GestureEvent, doubleTap: boolean): void {
    const finger = event.fingerInfos?.[0] ?? event.fingerList[0];
    if (!finger) {
      return;
    }
    if (!doubleTap) {
      this.onPageTap(finger.localX, finger.localY);
    } else if (this.imageReady) {
      this.getUIContext().animateTo({ duration: 180, curve: Curve.EaseOut }, (): void => {
        this.zoom.doubleTap(finger.localX, finger.localY);
      });
      this.zoomedPage = this.zoom.isZoomed() ? this.pageKey() : '';
    }
  }

  private releaseIfUnzoomed(): void {
    if (!this.zoom.isZoomed()) {
      this.releaseZoom();
    }
  }

  private pageKey(): string {
    return `${this.page.pageIndex}:${this.page.generation}`;
  }

  private startLoad(resetRetryCount: boolean): void {
    const nextKey = this.pageKey();
    if (this.activeKey === nextKey && (this.loading || this.imageReady || this.error.length > 0)) {
      return;
    }
    if (resetRetryCount) {
      this.renderRetryCount = 0;
      this.lastFailureReason = '';
    }
    this.activeKey = nextKey;
    const generation = ++this.loadGeneration;
    this.pageLabel = `${this.page.pageIndex + 1}`;
    this.imageUrl = '';
    this.progress = 0;
    this.loading = true;
    this.imageReady = false;
    this.error = '';
    this.stopRenderRetryTimer();
    this.startProgressTicker();
    void this.loadPage(generation);
  }

  private async loadPage(generation: number): Promise<void> {
    try {
      this.setProgress(8);
      const resolved = await this.onResolvePage(this.page);
      if (generation !== this.loadGeneration) {
        return;
      }
      if (resolved.displayUrl.length === 0) {
        throw new Error('图片地址为空');
      }
      this.pageLabel = resolved.page.pageLabel || `${this.page.pageIndex + 1}`;
      this.imageUrl = resolved.displayUrl;
      this.setProgress(88);
    } catch (error) {
      if (generation !== this.loadGeneration) {
        return;
      }
      this.retryOrFail(readerErrorMessage(error, '图片加载失败'));
    }
  }

  private readerFinalErrorMessage(fallback: string = '图片加载失败'): string {
    const reason = this.lastFailureReason.length > 0 ? this.lastFailureReason : fallback;
    if (reason.startsWith('图片加载失败') ||
      reason.startsWith('图片缓存失败') ||
      reason.startsWith('图片渲染失败') ||
      reason.startsWith('阅读器图片下载失败') ||
      reason.startsWith('当前图片缓存失败')) {
      return reason;
    }
    return `图片加载失败：${reason}`;
  }

  private setProgress(value: number): void {
    this.progress = Math.max(this.progress, Math.min(100, Math.floor(value)));
  }

  private startProgressTicker(): void {
    this.stopProgressTicker();
    const handle = setInterval(() => {
      if (!this.loading || this.imageReady) {
        return;
      }
      if (this.progress < 92) {
        const step = this.progress < 50 ? 4 : 2;
        this.progress = Math.min(92, this.progress + step);
      }
    }, 260);
    this.progressTimerId = Number(handle);
  }

  private stopProgressTicker(): void {
    if (this.progressTimerId >= 0) {
      clearInterval(this.progressTimerId);
      this.progressTimerId = -1;
    }
  }

  private stopRenderRetryTimer(): void {
    if (this.renderRetryTimerId >= 0) {
      clearTimeout(this.renderRetryTimerId);
      this.renderRetryTimerId = -1;
    }
  }

  private markImageReady(): void {
    this.progress = 100;
    this.loading = false;
    this.imageReady = true;
    this.error = '';
    this.renderRetryCount = 0;
    this.stopProgressTicker();
    this.stopRenderRetryTimer();
    this.onPageImageReady(this.page, this.imageUrl);
  }

  private retryOrFail(reason: string): void {
    this.lastFailureReason = reason;
    this.imageUrl = '';
    this.stopRenderRetryTimer();
    if (this.renderRetryCount < READER_IMAGE_RENDER_RETRY_LIMIT) {
      this.renderRetryCount++;
      const generation = this.loadGeneration;
      this.renderRetryTimerId = Number(setTimeout(() => {
        if (generation !== this.loadGeneration) {
          return;
        }
        this.renderRetryTimerId = -1;
        this.activeKey = '';
        this.startLoad(false);
      }, READER_IMAGE_RENDER_RETRY_DELAY_MS * this.renderRetryCount));
      return;
    }
    this.loading = false;
    this.error = this.readerFinalErrorMessage();
    this.stopProgressTicker();
  }

  @Builder
  private PageImage(url: string, generation: number): void {
    Image(url)
      .width('100%')
      .height('100%')
      .objectFit(ImageFit.Contain)
      .draggable(false)
      .scale({ x: this.zoom.scale, y: this.zoom.scale })
      .translate({ x: this.zoom.x, y: this.zoom.y })
      .backgroundColor('#FFFFFF')
      .opacity(this.imageReady ? 1 : 0)
      .onComplete((event) => {
        if (!this.acceptImageEvent(url, generation)) {
          return;
        }
        if (event) {
          this.recordImageSize(event.width, event.height);
          if (event.loadingStatus === 0) {
            return;
          }
        }
        this.markImageReady();
      })
      .onError(() => {
        if (this.acceptImageEvent(url, generation)) {
          this.onPageImageError(this.page, url);
          this.retryOrFail('图片渲染失败，请重试');
        }
      });
  }

  private acceptImageEvent(url: string, generation: number): boolean {
    return generation === this.loadGeneration && url === this.imageUrl && this.loading && !this.imageReady;
  }

  @Builder
  private LoadingState(): void {
    if (!this.imageReady) {
      Column({ space: 10 }) {
        if (this.error.length === 0) {
          LoadingProgress()
            .width(40)
            .height(40)
            .color('#C86B8C');
          Text(`${this.progress}%`)
            .fontSize(12)
            .fontColor('#6F5964');
        } else {
          Text(this.error)
            .fontSize(13)
            .fontColor('#B42318')
            .textAlign(TextAlign.Center)
            .maxLines(2);
          Button('重试')
            .height(28)
            .fontSize(12)
            .fontColor('#FFFFFF')
            .backgroundColor('#B42318')
            .borderRadius(6)
            .onClick(() => {
              this.activeKey = '';
              this.startLoad(true);
            });
        }
        if (this.pageLabel.length > 0) {
          Text(`第 ${this.pageLabel} 页`)
            .fontSize(11)
            .fontColor('#9A7D8A');
        }
      }
      .width(176)
      .padding({ left: 14, right: 14, top: 16, bottom: 16 })
      .backgroundColor('#FFFFFFFF')
      .borderRadius(6)
      .alignItems(HorizontalAlign.Center);
    }
  }

  build() {
    Stack({ alignContent: Alignment.Center }) {
      Column() {
      }
      .width('100%')
      .height('100%')
      .backgroundColor('#FFFFFF');

      if (this.imageUrl.length > 0) {
        this.PageImage(this.imageUrl, this.loadGeneration);
        if (this.imageReady && this.selected &&
          this.translation.matches(this.page.pageIndex, this.page.generation, this.imageUrl)) {
          MangaOverlay({ regions: this.translation.regions, aspect: this.zoom.aspect })
            .width('100%')
            .height('100%')
            .scale({ x: this.zoom.scale, y: this.zoom.scale })
            .translate({ x: this.zoom.x, y: this.zoom.y })
            .hitTestBehavior(HitTestMode.None);
        }
      }

      this.LoadingState();
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#FFFFFF')
    .clip(true)
    .onAreaChange((_old: Area, area: Area) => {
      this.zoom.setViewport(Number(area.width), Number(area.height));
      this.releaseIfUnzoomed();
    })
    .onDisAppear(() => this.releaseZoom())
    .onGestureJudgeBegin((info: GestureInfo) => {
      if ((info.type === GestureControl.GestureType.PAN_GESTURE && !this.zoom.isZoomed()) ||
        (info.type === GestureControl.GestureType.PINCH_GESTURE && !this.imageReady)) {
        return GestureJudgeResult.REJECT;
      }
      return GestureJudgeResult.CONTINUE;
    })
    .gesture(
      GestureGroup(GestureMode.Exclusive,
        PinchGesture({ fingers: 2, distance: 2 })
          .onActionStart((event: GestureEvent) => {
            this.zoomedPage = this.pageKey();
            this.zoom.beginPinch(event.pinchCenterX, event.pinchCenterY);
          })
          .onActionUpdate((event: GestureEvent) => {
            this.zoom.pinch(event.scale, event.pinchCenterX, event.pinchCenterY);
          })
          .onActionEnd(() => this.releaseIfUnzoomed())
          .onActionCancel(() => this.releaseIfUnzoomed()),
        PanGesture({ fingers: 1, isFingerCountLimited: true, direction: PanDirection.All, distance: 5 })
          .onActionStart(() => this.zoom.beginPan())
          .onActionUpdate((event: GestureEvent) => this.zoom.pan(event.offsetX, event.offsetY)),
        TapGesture({ count: 2, isFingerCountLimited: true, distanceThreshold: 10 })
          .onAction((event: GestureEvent) => this.handleTap(event, true)),
        TapGesture({ count: 1, isFingerCountLimited: true, distanceThreshold: 10 })
          .onAction((event: GestureEvent) => this.handleTap(event, false))
      )
    );
  }
}

@Component
export struct ReaderFullscreenPage {
  @Prop customLightness: boolean = false;
  @Prop overlayMaskColor: string = '#00000000';
  @Prop @Watch('syncChromeVisibility') titleBarVisible: boolean = false;
  @Prop @Watch('syncChromeVisibility') bottomBarVisible: boolean = false;
  @Prop @Watch('syncChromeVisibility') menuBarVisible: boolean = false;
  onReaderAreaChange: ReaderAreaChangeHandler = (_oldValue: Area, _newValue: Area): void => {};

  @BuilderParam negativeLayerContent: () => void = this.EmptySlot;
  @BuilderParam currentLayerContent: () => void = this.EmptySlot;
  @BuilderParam positiveLayerContent: () => void = this.EmptySlot;
  @BuilderParam loadingOverlayContent: () => void = this.EmptySlot;
  @BuilderParam titleBarContent: () => void = this.EmptySlot;
  @BuilderParam statusBarContent: () => void = this.EmptySlot;
  @BuilderParam menuBarContent: () => void = this.EmptySlot;

  @State private viewportHeight: number = 720;
  @State private titleBarMounted: boolean = false;
  @State private titleBarOpacity: number = 0;
  @State private titleBarOffsetY: number = -READER_CHROME_SLIDE_DISTANCE;
  @State private bottomBarMounted: boolean = false;
  @State private bottomBarOpacity: number = 0;
  @State private bottomBarOffsetY: number = READER_CHROME_SLIDE_DISTANCE;
  @State private bottomBarMeasuredHeight: number = 0;
  @State private menuBarMounted: boolean = false;
  @State private menuBarOpacity: number = 0;
  @State private menuBarOffsetY: number = READER_CHROME_SLIDE_DISTANCE;
  @State private menuBarMeasuredHeight: number = 0;
  @State private menuBarHeightAutomatic: boolean = true;
  @State private menuBarAnimatedHeight: number = 0;

  private chromeActive: boolean = false;
  private chromeAnimationGeneration: number = 0;

  aboutToAppear(): void {
    this.chromeActive = true;
    this.syncChromeVisibility();
  }

  aboutToDisappear(): void {
    this.chromeActive = false;
    this.chromeAnimationGeneration++;
    this.titleBarMounted = false;
    this.titleBarOpacity = 0;
    this.titleBarOffsetY = -READER_CHROME_SLIDE_DISTANCE;
    this.bottomBarMounted = false;
    this.menuBarMounted = false;
    this.bottomBarOpacity = 0;
    this.menuBarOpacity = 0;
    this.bottomBarOffsetY = READER_CHROME_SLIDE_DISTANCE;
    this.menuBarOffsetY = READER_CHROME_SLIDE_DISTANCE;
    this.bottomBarMeasuredHeight = 0;
    this.menuBarMeasuredHeight = 0;
    this.menuBarHeightAutomatic = true;
    this.menuBarAnimatedHeight = 0;
  }

  private shouldDisplayBottomBar(): boolean {
    return this.bottomBarVisible || this.menuBarVisible;
  }

  private bottomBarHeight(): Length {
    if (!this.bottomBarMounted) {
      return 0;
    }
    if (!this.shouldDisplayBottomBar() && this.bottomBarMeasuredHeight > 0) {
      return Math.min(this.bottomBarMeasuredHeight, Math.max(1, this.viewportHeight * 0.8));
    }
    return 'auto';
  }

  private menuBarHeight(): Length {
    return this.menuBarHeightAutomatic ? 'auto' : Math.max(0, this.menuBarAnimatedHeight);
  }

  private syncChromeVisibility(): void {
    if (!this.chromeActive) {
      return;
    }
    const generation = ++this.chromeAnimationGeneration;
    const showBar = this.shouldDisplayBottomBar();
    const showMenu = this.menuBarVisible;
    if (this.titleBarVisible) {
      this.titleBarMounted = true;
    }
    if (showMenu && !this.menuBarMounted) {
      // The menu already moves with its parent unless a status banner is on screen.
      this.menuBarOpacity = this.bottomBarMounted ? 0 : 1;
      this.menuBarOffsetY = this.bottomBarMounted ? READER_CHROME_SLIDE_DISTANCE : 0;
      this.menuBarHeightAutomatic = true;
      this.menuBarMounted = true;
    }
    if (showBar && !this.bottomBarMounted) {
      this.bottomBarOpacity = 0;
      this.bottomBarOffsetY = READER_CHROME_SLIDE_DISTANCE;
      this.bottomBarMounted = true;
    }
    if (!showMenu && showBar && this.menuBarMounted &&
      this.menuBarHeightAutomatic && this.menuBarMeasuredHeight > 0) {
      // A status banner keeps the material shell visible. Collapse the menu's
      // measured space along with its exit instead of jumping after removal.
      this.menuBarAnimatedHeight = this.menuBarMeasuredHeight;
      this.menuBarHeightAutomatic = false;
    }
    // Mount first, then animate in the next frame. A generation check also
    // invalidates queued frames and finishes when visibility changes rapidly.
    this.getUIContext().postFrameCallback(new ReaderChromeFrameCallback((): void => {
      if (!this.chromeActive || generation !== this.chromeAnimationGeneration) {
        return;
      }
      if (this.titleBarMounted || this.bottomBarMounted) {
        this.animateChrome(generation);
      }
    }));
  }

  private animateChrome(generation: number): void {
    const showBar = this.shouldDisplayBottomBar();
    this.getUIContext().animateTo({
      duration: READER_CHROME_ANIMATION_DURATION_MS,
      curve: Curve.EaseOut,
      onFinish: (): void => {
        if (!this.chromeActive || generation !== this.chromeAnimationGeneration) {
          return;
        }
        if (!this.titleBarVisible) {
          this.titleBarMounted = false;
        }
        if (!showBar) {
          this.bottomBarMounted = false;
          this.bottomBarMeasuredHeight = 0;
        }
        if (!this.menuBarVisible) {
          this.menuBarMounted = false;
          this.menuBarMeasuredHeight = 0;
          this.menuBarHeightAutomatic = true;
          this.menuBarAnimatedHeight = 0;
        }
      }
    }, (): void => {
      this.titleBarOpacity = this.titleBarVisible ? 1 : 0;
      this.titleBarOffsetY = this.titleBarVisible ? 0 : -READER_CHROME_SLIDE_DISTANCE;
      this.bottomBarOpacity = showBar ? 1 : 0;
      this.bottomBarOffsetY = showBar ? 0 : READER_CHROME_SLIDE_DISTANCE;
      if (showBar) {
        this.menuBarOpacity = this.menuBarVisible ? 1 : 0;
        this.menuBarOffsetY = this.menuBarVisible ? 0 : READER_CHROME_SLIDE_DISTANCE;
      }
      if (this.menuBarVisible) {
        // Return to intrinsic height when reopening so the independent settings
        // panel animation continues to resize the menu normally.
        this.menuBarHeightAutomatic = true;
      } else if (showBar && !this.menuBarHeightAutomatic) {
        this.menuBarAnimatedHeight = 0;
      }
    });
  }

  @Builder
  private EmptySlot(): void {
  }

  @Builder
  private ReaderCanvas(): void {
    Stack({ alignContent: Alignment.Center }) {
      this.negativeLayerContent();
      this.currentLayerContent();
      this.positiveLayerContent();

      if (this.customLightness) {
        Column() {
        }
        .width('100%')
        .height('100%')
        .backgroundColor(this.overlayMaskColor)
        .hitTestBehavior(HitTestMode.None);
      }

      this.loadingOverlayContent();
    }
    .width('100%')
    .height('100%')
    .backgroundColor('#000000')
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM]);
  }

  @Builder
  private ReaderTitleBar(): void {
    Column() {
      this.titleBarContent();
    }
    .width('100%')
    .opacity(this.titleBarOpacity)
    .translate({ y: this.titleBarOffsetY })
    .hitTestBehavior(HitTestMode.None);
  }

  @Builder
  private ReaderBottomBar(): void {
    if (this.bottomBarMounted) {
      Column() {
        Scroll() {
          Column({ space: 0 }) {
            this.statusBarContent();
            if (this.menuBarMounted) {
              Column() {
                this.menuBarContent();
              }
              .width('100%')
              .height(this.menuBarHeight())
              .clip(true)
              .opacity(this.menuBarOpacity)
              .translate({ y: this.menuBarOffsetY })
              .hitTestBehavior(this.menuBarVisible ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
              .onAreaChange((_oldValue: Area, newValue: Area): void => {
                const nextHeight = Math.max(0, Number(newValue.height));
                if (this.menuBarVisible && this.menuBarHeightAutomatic && nextHeight > 0 &&
                  Math.abs(nextHeight - this.menuBarMeasuredHeight) >= 1) {
                  this.menuBarMeasuredHeight = nextHeight;
                }
              });
            }
          }
          .width('100%');
        }
        .width('100%')
        .height(this.bottomBarHeight())
        .constraintSize({ maxHeight: Math.max(1, this.viewportHeight * 0.8) })
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Spring);
      }
      .width('100%')
      .borderRadius({ topLeft: 20, topRight: 20 })
      .clip(true)
      .systemMaterial(IMMERSIVE_TOOLBAR_MATERIAL)
      .opacity(this.bottomBarOpacity)
      .translate({ y: this.bottomBarOffsetY })
      .hitTestBehavior(this.shouldDisplayBottomBar() ? HitTestMode.Default : HitTestMode.BLOCK_DESCENDANTS)
      .onAreaChange((_oldValue: Area, newValue: Area): void => {
        const nextHeight = Math.max(0, Number(newValue.height));
        if (this.shouldDisplayBottomBar() && nextHeight > 0 &&
          Math.abs(nextHeight - this.bottomBarMeasuredHeight) >= 1) {
          this.bottomBarMeasuredHeight = nextHeight;
        }
      });
    }
  }

  build() {
    // Generic immersive materials are supported in a native Navigation title bar
    // and a horizontal Tabs bottom TabBar. Keep both bars above the full image canvas.
    Navigation() {
      Tabs({ barPosition: BarPosition.End, index: 0 }) {
        TabContent() {
          this.ReaderCanvas();
        }
        .tabBar(this.ReaderBottomBar);
      }
      .width('100%')
      .height('100%')
      .vertical(false)
      .scrollable(false)
      .barMode(BarMode.Fixed)
      .barHeight(this.bottomBarHeight(), true)
      .barOverlap(true)
      .barBackgroundColor(Color.Transparent)
      .barBackgroundBlurStyle(BlurStyle.NONE)
      .divider(null)
      .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM]);
    }
    .width('100%')
    .height('100%')
    .mode(NavigationMode.Stack)
    .hideBackButton(true)
    .hideToolBar(true)
    .title({ builder: this.ReaderTitleBar, height: 52 }, {
      backgroundColor: Color.Transparent,
      barStyle: BarStyle.STACK
    })
    .hideTitleBar(!this.titleBarMounted, false)
    .ignoreLayoutSafeArea([LayoutSafeAreaType.SYSTEM], [LayoutSafeAreaEdge.TOP, LayoutSafeAreaEdge.BOTTOM])
    .onAreaChange((oldValue: Area, newValue: Area) => {
      const nextHeight = Math.max(1, Number(newValue.height));
      if (Math.abs(nextHeight - this.viewportHeight) >= 1) {
        this.viewportHeight = nextHeight;
      }
      this.onReaderAreaChange(oldValue, newValue);
    })
    .backgroundColor('#000000')
    .expandSafeArea([SafeAreaType.SYSTEM], [SafeAreaEdge.TOP, SafeAreaEdge.BOTTOM]);
  }
}

@Component
export struct ReaderInlinePage {
  @BuilderParam content: () => void = this.EmptySlot;

  @Builder
  private EmptySlot(): void {
  }

  build() {
    Column({ space: 12 }) {
      this.content();
    }
    .width('100%');
  }
}
