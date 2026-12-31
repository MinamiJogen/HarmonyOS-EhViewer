import { ReaderResolvedPage } from '../../reader/ReaderPreloader';
import { ReaderLayout, ReaderSpread, readerSpreads, readerSpreadIndex, readerSpreadHorizontal, copyReaderLayout,
  passesReaderEnd } from '../../reader/ReaderLayout';
import { image } from '@kit.ImageKit';
import { prepareReaderArt, readerEffectsEnabled, ReaderArtCrop, ReaderArtResult, readerToneFilter, releaseReaderMap } from '../../reader/ReaderArt';
import { MangaPage } from '../../reader/translation/MangaSession';
import { MangaRegion } from '../../reader/translation/MangaRegions';
import { MangaOverlay } from '../../reader/translation/MangaOverlay';
import { display, FrameCallback, LengthMetrics, uiMaterial, window } from '@kit.ArkUI';
import hdrCapability from '@ohos.graphics.hdrCapability';
import { ReaderZoom } from '../../reader/ReaderZoom';
import { IMMERSIVE_READER_NOTICE_MATERIAL, IMMERSIVE_TOOLBAR_MATERIAL } from '../../styles/ImmersiveMaterials';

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
  private resizeListeners: Array<() => void> = [];
  private activeRows: ReaderSpread[] = [];
  private count: number = 0;
  private reversed: boolean = false;
  private generation: number = 0;
  private notifyPending: boolean = false;

  public reload(count: number, reversed: boolean, generation: number): void {
    if (this.count === count && this.reversed === reversed && this.generation === generation) {
      return;
    }
    if (this.count !== count || this.generation !== generation) this.activeRows = [];
    this.count = count;
    this.reversed = reversed;
    this.generation = generation;
    this.notifyDataReloaded();
  }

  public totalCount(): number {
    return this.count;
  }

  public setSpreads(rows: ReaderSpread[], active: boolean): void {
    if (active) this.activeRows = rows;
    else if (this.activeRows === rows) this.activeRows = [];
  }

  // Resolve every step against the physical anchor, including repeated key or
  // tap events received before the next frame has updated the visible range.
  public adjacentPage(page: number, forward: boolean): number {
    const step = forward ? 1 : -1;
    if (!this.activeRows.length) return page + step;
    const index = readerSpreadIndex(this.activeRows, page) + step;
    if (index < 0) return -1;
    if (index >= this.activeRows.length) return this.count;
    return this.activeRows[index].first;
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

  public watchSize(listener: () => void, active: boolean): void {
    this.resizeListeners = this.resizeListeners.filter((item: () => void) => item !== listener);
    if (active) this.resizeListeners.push(listener);
  }

  private notifyDataReloaded(): void {
    if ((this.listeners.length === 0 && this.resizeListeners.length === 0) || this.notifyPending) {
      return;
    }
    this.notifyPending = true;
    setTimeout(() => {
      this.notifyPending = false;
      for (const listener of this.resizeListeners) listener();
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

// A spread is an independent projection. Never change the page count or the
// preloader's keys when two images share one Swiper item.
class ReaderSpreadData implements IDataSource {
  readonly rows: ReaderSpread[];
  readonly reversed: boolean;
  readonly horizontal: boolean;
  readonly generation: number;
  readonly pages: number;

  constructor(rows: ReaderSpread[] = [], reversed: boolean = false, horizontal: boolean = false,
    generation: number = -1, pages: number = 0) {
    this.rows = rows;
    this.reversed = reversed;
    this.horizontal = horizontal;
    this.generation = generation;
    this.pages = pages;
  }

  matches(next: ReaderSpreadData): boolean {
    return this.reversed === next.reversed && this.horizontal === next.horizontal &&
      this.generation === next.generation && this.pages === next.pages &&
      this.rows.length === next.rows.length &&
      this.rows.every((r: ReaderSpread, i: number) =>
        r.first === next.rows[i].first && r.second === next.rows[i].second);
  }

  totalCount(): number {
    return this.rows.length;
  }

  getData(index: number): ReaderSpread {
    return this.rows[this.reversed ? this.rows.length - 1 - index : index];
  }

  // Immutable for the lifetime of this Swiper. Old callbacks must never
  // interpret an index using a replacement projection.
  registerDataChangeListener(_watch: DataChangeListener): void {}
  unregisterDataChangeListener(_watch: DataChangeListener): void {}
}

@Component
export struct ReaderSwiperView {
  controller: SwiperController = new SwiperController();
  dataSource: ReaderPageDataSource = new ReaderPageDataSource();
  @Prop @Watch('selectionMoved') currentIndex: number = 0;
  @State @Watch('resumeGroups') private zoomedPage: string = '';
  @Prop cachedCount: number = 2;
  @Prop vertical: boolean = false;
  @Prop itemSpace: number = 0;
  @Prop fitContain: boolean = true;
  @Prop translating: boolean = false;
  @Prop translations: MangaPage[] = [];
  @Prop fineRevision: number = -1;
  @Prop fineJobId: string = '';
  @Prop fineLanguage: string = '';
  fineRegionsFor: (index: number) => MangaRegion[] = (_index: number): MangaRegion[] => [];
  @Prop @Watch('layoutChanged') layout: ReaderLayout = new ReaderLayout();
  @Prop @Watch('resetSource') sourceVersion: number = 0;
  @Prop @Watch('resize') screenWidth: number = 1;
  @Prop @Watch('resize') screenHeight: number = 1;
  @Prop @Watch('moveList') seekSignal: number = 0;
  onIndexChange: ReaderSwiperIndexChangeHandler = (_index: number): void => {};
  onPageTap: ReaderPageTapHandler = (_x: number, _y: number): void => {};
  onPageAction: (index: number) => void = (_index: number): void => {};
  onStep: (next: boolean) => void = (_next: boolean): void => {};
  onInteraction: (active: boolean) => void = (_active: boolean): void => {};
  onStripRange: (first: number, last: number) => void = (_first: number, _last: number): void => {};
  onSpread: (first: number, last: number) => void = (_first: number, _last: number): void => {};
  onFinish: () => void = (): void => {};
  onResolvePage: ReaderPageResolveHandler = async (_page: ReaderVirtualPage): Promise<ReaderResolvedPage> => {
    throw new Error('阅读器尚未初始化');
  };
  onPageImageReady: ReaderPageImageStateHandler = (_page: ReaderVirtualPage, _imageUrl: string): void => {};
  onPageImageError: ReaderPageImageStateHandler = (_page: ReaderVirtualPage, _imageUrl: string): void => {};

  private spreadData: ReaderSpreadData = new ReaderSpreadData();
  private sourceResized: () => void = () => {
    if (this.paired() && this.spreadData.pages !== this.dataSource.totalCount()) this.regroup();
  };
  private aspects: Map<number, number> = new Map();
  private scroller: Scroller = new Scroller();
  private groupingTimer: number = -1;
  private regroupPending: boolean = false;
  private touches: Set<number> = new Set();
  private animating: boolean = false;
  private mounted: boolean = false;
  private scrollTarget: number = -1;
  private scrollTimer: number = -1;
  private pinchAnchor: number = 0;
  private pinchBase: number = 1;
  private pinchY: number = 0;
  private pinchX: number = 0;
  private panBase: number = 0;
  private inPinch: boolean = false;
  private atBookEnd: boolean = false;
  private layoutKey: string = '';
  @State private sharedZoom: number = 1;
  @State private slideX: number = 0;
  @State private groupIndex: number = 0;
  @State private spreadCount: number = 0;
  @State private spreadVersion: number = 0;
  @State private lastVisible: number = 0;

  aboutToAppear(): void {
    this.mounted = true;
    this.dataSource.watchSize(this.sourceResized, true);
    this.layoutChanged();
  }

  aboutToDisappear(): void {
    this.mounted = false;
    this.resetInteraction();
    this.dataSource.watchSize(this.sourceResized, false);
    this.dataSource.setSpreads(this.spreadData.rows, false);
    clearTimeout(this.groupingTimer);
    clearTimeout(this.scrollTimer);
    this.groupingTimer = -1;
    this.scrollTimer = -1;
  }

  private resetSource(): void {
    this.aspects.clear();
    this.clearZoom();
    this.layoutKey = '';
    this.atBookEnd = false;
    this.layoutChanged();
    this.moveList();
  }

  private layoutChanged(): void {
    const key = [this.layout.continuous, this.layout.dual, this.layout.cover, this.layout.offset].join('/') +
      '/' + this.layout.direction + this.layout.scaling + '/' + this.layout.fixedScale;
    if (key === this.layoutKey) return;
    this.resetInteraction();
    this.layoutKey = key;
    this.sharedZoom = this.layout.scaling === '4' ? Math.max(1, this.layout.fixedScale / 100) : 1;
    this.slideX = 0;
    this.regroup();
  }

  private resize(): void {
    this.slideX = this.clampX(this.slideX);
    if (this.paired()) {
      this.clearZoom();
      this.scheduleGroups();
    }
  }

  private clearZoom(): void {
    this.zoomedPage = '';
  }

  private selectionMoved(): void {
    this.clearZoom();
    this.updateGroup();
    if (this.layout.continuous && (this.currentIndex < this.firstVisible || this.currentIndex > this.lastVisible)) {
      this.moveList();
    }
  }

  private paired(): boolean {
    return this.layout.dual && this.layout.direction !== '2' && !this.layout.continuous;
  }

  // The strip has no pager version. Ignore callbacks from a replaced layout.
  private currentSurface(version?: number): boolean {
    return this.mounted && (this.layout.continuous ? version === undefined :
      version === (this.paired() ? this.spreadVersion : -1));
  }

  private interacting(): boolean {
    return this.touches.size > 0 || this.animating;
  }

  private resetInteraction(): void {
    if (!this.interacting()) return;
    this.touches.clear();
    this.animating = false;
    this.onInteraction(false);
  }

  private trackTouch(event: TouchEvent, version?: number): void {
    if (!this.currentSurface(version) || event.type === TouchType.Move) return;
    const before = this.interacting();
    if (event.type === TouchType.Cancel || (event.type === TouchType.Up && !event.changedTouches.length)) {
      this.touches.clear();
    } else {
      const changed = event.changedTouches.length ? event.changedTouches : event.touches;
      for (const touch of changed) {
        if (event.type === TouchType.Down) this.touches.add(touch.id);
        else if (event.type === TouchType.Up) this.touches.delete(touch.id);
      }
    }
    const active = this.interacting();
    if (before !== active) this.onInteraction(active);
    if (!active) this.resumeGroups();
  }

  private trackAnimation(active: boolean, version?: number): void {
    if (!this.currentSurface(version) || this.animating === active) return;
    this.animating = active;
    if (!this.touches.size) this.onInteraction(active);
    if (!active) this.resumeGroups();
  }

  private scheduleGroups(): void {
    if (!this.mounted || !this.paired()) return;
    this.regroupPending = true;
    clearTimeout(this.groupingTimer);
    this.groupingTimer = setTimeout(() => {
      this.groupingTimer = -1;
      if (this.interacting() || this.zoomedPage.length > 0) return;
      this.regroup();
    }, 72);
  }

  private resumeGroups(): void {
    if (this.regroupPending && !this.interacting() && !this.zoomedPage) this.scheduleGroups();
  }

  private reportAspect(page: number, ratio: number, generation: number): void {
    if (!this.mounted || generation !== this.sourceVersion || ratio <= 0 || !Number.isFinite(ratio)) return;
    const changed = ((this.aspects.get(page) ?? 0) > 1) !== (ratio > 1);
    this.aspects.set(page, ratio);
    if (changed) this.scheduleGroups();
  }

  private regroup(): void {
    clearTimeout(this.groupingTimer);
    this.groupingTimer = -1;
    this.regroupPending = false;
    if (!this.paired()) {
      if (this.spreadCount > 0) this.invalidateSpread();
      this.spreadCount = 0;
      this.dataSource.setSpreads(this.spreadData.rows, false);
      this.spreadData = new ReaderSpreadData();
      this.onSpread(-1, -1);
      return;
    }
    const count = this.dataSource.totalCount();
    const horizontal = readerSpreadHorizontal(this.screenWidth, this.screenHeight);
    const rows = readerSpreads(count, horizontal, this.layout.cover, this.layout.offset, this.aspects);
    const next = new ReaderSpreadData(rows, this.layout.direction === '1', horizontal, this.sourceVersion, count);
    if (!this.spreadData.matches(next)) {
      this.invalidateSpread();
      this.spreadData = next;
      this.spreadCount = rows.length;
    }
    this.dataSource.setSpreads(this.spreadData.rows, true);
    if (!count) this.onSpread(-1, -1);
    this.updateGroup();
  }

  private invalidateSpread(): void {
    this.spreadVersion++;
    this.atBookEnd = false;
    this.resetInteraction();
    this.clearZoom();
  }

  private updateGroup(): void {
    if (!this.paired() || this.spreadCount < 1) return;
    const row = readerSpreadIndex(this.spreadData.rows, this.dataSource.getData(this.currentIndex).pageIndex);
    this.groupIndex = this.spreadData.reversed ? this.spreadCount - 1 - row : row;
    const item = this.spreadData.rows[row];
    this.onSpread(item.first, Math.max(item.first, item.second));
  }

  private changeGroup(index: number, version: number): void {
    if (!this.mounted || version !== this.spreadVersion || !this.paired() || index === this.groupIndex ||
      this.spreadData.pages !== this.dataSource.totalCount() || this.spreadData.generation !== this.sourceVersion) return;
    const row = this.spreadData.getData(index);
    if (!row) return;
    this.groupIndex = index;
    this.onSpread(row.first, Math.max(row.first, row.second));
    this.onIndexChange(this.spreadData.reversed ? this.dataSource.totalCount() - row.first - 1 : row.first);
  }

  private moveList(): void {
    if (!this.layout.continuous) return;
    this.scrollTarget = this.currentIndex;
    clearTimeout(this.scrollTimer);
    this.scrollTimer = setTimeout(() => {
      if (this.layout.continuous && this.scrollTarget >= 0) {
        this.scroller.scrollToIndex(this.scrollTarget, false, ScrollAlign.START);
      }
      this.scrollTarget = -1;
    }, 16);
  }

  private clampX(x: number): number {
    const limit = Math.max(0, this.screenWidth * (this.sharedZoom - 1) / 2);
    return Math.max(-limit, Math.min(limit, x));
  }

  private pinchStart(x: number, y: number): void {
    this.inPinch = true;
    this.pinchBase = this.sharedZoom;
    this.pinchX = (x - this.screenWidth / 2 - this.slideX) / this.sharedZoom;
    try {
      const anchor = this.scroller.getItemIndex(x, y);
      this.pinchAnchor = anchor < 0 ? this.currentIndex : anchor;
      this.pinchY = (y - this.scroller.getItemRect(this.pinchAnchor).y) / this.sharedZoom;
    } catch (_) {
      this.pinchAnchor = this.currentIndex;
      this.pinchY = y / this.sharedZoom;
    }
  }

  private pinchTo(x: number, y: number, zoom: number): void {
    if (!Number.isFinite(zoom)) return;
    this.sharedZoom = Math.min(4, Math.max(1, zoom));
    this.slideX = this.clampX(x - this.screenWidth / 2 - this.pinchX * this.sharedZoom);
    this.scroller.scrollToIndex(this.pinchAnchor, false, ScrollAlign.START,
      { extraOffset: LengthMetrics.vp(this.pinchY * this.sharedZoom - y) });
  }

  @State private firstVisible: number = 0;

  private selectedPage(index: number): boolean {
    if (this.layout.continuous) return index >= this.firstVisible && index <= this.lastVisible;
    if (this.paired() && this.spreadCount > 0) {
      const pair = this.spreadData.getData(this.groupIndex);
      return !!pair && (index === pair.first || index === pair.second);
    }
    return index === this.dataSource.getData(this.currentIndex).pageIndex;
  }

  // Keep the whole book out of the Swiper's reactive copies. A new source
  // can still have old slots on screen during an animated transition.
  private selectedFineRegions(page: ReaderVirtualPage): MangaRegion[] {
    if (this.fineRevision < 0 || page.generation !== this.sourceVersion || !this.selectedPage(page.pageIndex)) return [];
    return this.fineRegionsFor(page.pageIndex);
  }

  // A swipe that only makes the final image visible must never skip that image.
  private beginEndGesture(): void {
    const last = this.dataSource.totalCount() - 1;
    this.atBookEnd = !this.inPinch && !this.zoomedPage && last >= 0 && this.selectedPage(last) &&
      (!this.layout.continuous || this.scroller.isAtEnd());
  }

  private finishEndGesture(event: GestureEvent): void {
    if (this.atBookEnd && !this.inPinch && !this.zoomedPage &&
      passesReaderEnd(this.layout.direction, event.offsetX, event.offsetY)) this.onFinish();
    this.atBookEnd = false;
  }

  @Builder
  private Slot(item: ReaderVirtualPage, side: number) {
    ReaderImagePage({
      page: item,
      selected: this.selectedPage(item.pageIndex),
      zoomedPage: $zoomedPage,
      fitContain: this.fitContain,
      translating: this.translating,
      translations: this.translations,
      fineRegions: this.selectedFineRegions(item),
      fineJobId: this.fineJobId,
      fineLanguage: this.fineLanguage,
      layout: this.layout,
      viewport: this.screenWidth,
      vertical: this.vertical,
      sharedZoom: this.sharedZoom,
      slideX: this.slideX,
      onAspect: (index: number, shape: number) => this.reportAspect(index, shape, item.generation),
      onPageTap: (x: number, y: number) => {
        const second = side === 1;
        this.onPageTap(second && this.spreadData.horizontal ? x + this.screenWidth / 2 : x,
          second && !this.spreadData.horizontal ? y + this.screenHeight / 2 : y);
      },
      onLongPress: this.onPageAction,
      onStep: this.onStep,
      onResolvePage: this.onResolvePage,
      onPageImageReady: this.onPageImageReady,
      onPageImageError: this.onPageImageError
    });
  }

  @Builder
  private SpreadSlot(index: number, side: number) {
    Stack() {
      this.Slot({ pageIndex: index, generation: this.sourceVersion }, side);
    }
    .height(this.spreadData.horizontal || side < 0 ? '100%' : '50%')
    .width(this.spreadData.horizontal && side >= 0 ? '50%' : '100%')
    .clip(true)
    .transition(TransitionEffect.OPACITY.animation({ duration: 170, curve: Curve.EaseOut }));
  }

  @Builder
  private Pair(row: ReaderSpread) {
    Flex({ direction: this.spreadData.horizontal ? FlexDirection.Row : FlexDirection.Column }) {
      if (row.second < 0) {
        this.SpreadSlot(row.first, -1);
      } else {
        this.SpreadSlot(this.spreadData.horizontal && this.spreadData.reversed ? row.second : row.first, 0);
        this.SpreadSlot(this.spreadData.horizontal && this.spreadData.reversed ? row.first : row.second, 1);
      }
    }.width('100%').height('100%');
  }

  @Builder
  private Strip() {
    List({ space: this.itemSpace > 0 ? 8 : 0, scroller: this.scroller, initialIndex: this.currentIndex }) {
      LazyForEach(this.dataSource, (item: ReaderVirtualPage) => {
        ListItem() {
          Stack({ alignContent: Alignment.Center }) {
            this.Slot(item, -1);
          }.width('100%').clip(true);
        }.width('100%');
      }, (item: ReaderVirtualPage) => 'strip:' + item.pageIndex + ':' + item.generation);
    }
    .width('100%').height('100%').cachedCount(2)
    .scrollBar(BarState.Off)
    .onTouch((event: TouchEvent) => this.trackTouch(event))
    .onScrollStart(() => this.trackAnimation(true))
    .onScrollStop(() => this.trackAnimation(false))
    .onScrollIndex((start: number, end: number) => {
      this.firstVisible = start;
      this.lastVisible = end;
      this.onStripRange(start, end);
      if (!this.inPinch && this.scrollTarget < 0 && start >= 0 && start !== this.currentIndex) {
        this.onIndexChange(start);
      }
    })
    .parallelGesture(
      GestureGroup(GestureMode.Exclusive,
        PinchGesture({ fingers: 2, distance: 2 })
          .onActionStart((event: GestureEvent) => this.pinchStart(event.pinchCenterX, event.pinchCenterY))
          .onActionUpdate((event: GestureEvent) => {
            this.pinchTo(event.pinchCenterX, event.pinchCenterY, event.scale * this.pinchBase);
          })
          .onActionEnd(() => { this.inPinch = false; })
          .onActionCancel(() => { this.inPinch = false; }),
        PanGesture({ fingers: 1, direction: PanDirection.Horizontal, isFingerCountLimited: true })
          .onActionStart(() => { this.panBase = this.slideX; })
          .onActionUpdate((event: GestureEvent) => { this.slideX = this.clampX(this.panBase + event.offsetX); }),
        PanGesture({ fingers: 1, direction: PanDirection.Vertical, isFingerCountLimited: true })
          .onActionStart(() => this.beginEndGesture())
          .onActionEnd((event: GestureEvent) => this.finishEndGesture(event))
          .onActionCancel(() => { this.atBookEnd = false; }),
        TapGesture({ count: 2 })
          .onAction((event: GestureEvent) => {
            if (this.layout.doubleTap !== 0) return;
            const finger = event.fingerInfos?.[0] ?? event.fingerList[0];
            if (!finger) return;
            const x = finger.localX;
            const y = finger.localY;
            this.pinchStart(x, y);
            this.getUIContext().animateTo({ duration: 180, curve: Curve.EaseOut }, () => {
              this.pinchTo(x, y, this.sharedZoom > 1 ? 1 : 2);
            });
            this.inPinch = false;
          })
      )
    );
  }

  @Builder
  private Pager(version: number) {
      Swiper(version < 0 ? this.controller : undefined) {
        if (version >= 0) {
          LazyForEach(this.spreadData, (row: ReaderSpread) => {
            this.Pair(row);
          }, (row: ReaderSpread) => version + ':' + row.first + ':' + row.second);
        } else {
          LazyForEach(this.dataSource, (item: ReaderVirtualPage) => {
            this.Slot(item, -1);
          }, (item: ReaderVirtualPage) => item.pageIndex + ':' + item.generation);
        }
      }
      .width('100%')
      .height('100%')
      .index(version >= 0 ? this.groupIndex : this.currentIndex)
      .cachedCount(this.cachedCount)
      .vertical(this.vertical)
      .itemSpace(this.itemSpace)
      .indicator(false)
      .loop(false)
      .disableSwipe(this.zoomedPage.length > 0)
      .onGestureJudgeBegin((info: GestureInfo, event: BaseGestureEvent) => {
        return info.type === GestureControl.GestureType.PAN_GESTURE &&
          (event.fingerInfos ?? event.fingerList).length > 1 ?
          GestureJudgeResult.REJECT : GestureJudgeResult.CONTINUE;
      })
      .duration(180)
      .effectMode(EdgeEffect.Spring)
      .onTouch((event: TouchEvent) => this.trackTouch(event, version))
      .onAnimationStart(() => this.trackAnimation(true, version))
      .onAnimationEnd(() => this.trackAnimation(false, version))
      .parallelGesture(
        PanGesture({ fingers: 1, isFingerCountLimited: true,
          direction: this.vertical ? PanDirection.Vertical : PanDirection.Horizontal })
          .onActionStart(() => this.beginEndGesture())
          .onActionEnd((event: GestureEvent) => this.finishEndGesture(event))
          .onActionCancel(() => { this.atBookEnd = false; })
      )
      .onChange((index: number) => {
        if (version >= 0) this.changeGroup(index, version);
        else if (!this.paired() && !this.layout.continuous) this.onIndexChange(index);
      });
  }

  build() {
    if (this.layout.continuous) {
      this.Strip();
    } else if (this.paired()) {
      // A new page grouping gets a fresh pager at the physical page's new
      // index. Late animation callbacks are identified by their old version.
      ForEach([this.spreadVersion], (version: number) => {
        this.Pager(version);
      }, (version: number) => version.toString());
    } else {
      this.Pager(-1);
    }
  }
}

// On API 26 a generic Button only gets immersive material in a Navigation
// title or a horizontal end TabBar. Keep the material area local to the
// floating control so there is no extra full-screen touch surface.
@Component
struct ReaderFloatingMaterial {
  @BuilderParam content: () => void;

  @Builder
  private Surface(): void {
    this.content();
  }

  build() {
    Tabs({ barPosition: BarPosition.End, index: 0 }) {
      TabContent() {}.tabBar(this.Surface);
    }
    .width('100%').height('100%')
    .vertical(false).scrollable(false)
    .barMode(BarMode.Fixed)
    .barHeight('100%')
    .barOverlap(true)
    .barBackgroundColor(Color.Transparent)
    .barBackgroundBlurStyle(BlurStyle.NONE)
    .divider(null);
  }
}

@Component
export struct ReaderProcessingNotice {
  @Prop message: string = '';
  @Prop busy: boolean = true;

  @Builder
  private Notice(): void {
    Row() {
      Button({ type: ButtonType.Capsule, buttonStyle: ButtonStyleMode.NORMAL }) {
        Row({ space: 7 }) {
          if (this.busy) {
            LoadingProgress().width(15).height(15).color($r('sys.color.font_primary'));
          }
          Text(this.message).fontSize(13).fontWeight(FontWeight.Medium)
            .fontColor($r('sys.color.font_primary')).maxLines(2).textAlign(TextAlign.Center);
        }
      }
      .padding({ left: 14, right: 14, top: 9, bottom: 9 })
      .backgroundColor(uiMaterial.isImmersiveMaterialSupported() ?
        Color.Transparent : $r('sys.color.comp_background_primary'))
      .systemMaterial(IMMERSIVE_READER_NOTICE_MATERIAL)
      .shadow({ radius: 0 })
      .focusable(false);
    }
    .justifyContent(FlexAlign.Center).padding({ left: 12, right: 12 });
  }

  build() {
    Column() {
      ReaderFloatingMaterial({ content: (): void => { this.Notice(); } }).width('100%').height(68);
    }
    .width('100%').height('100%').padding({ top: 56 })
    .alignItems(HorizontalAlign.Center).justifyContent(FlexAlign.Start)
    .hitTestBehavior(HitTestMode.BLOCK_DESCENDANTS)
    .transition(TransitionEffect.OPACITY.animation({ duration: 140 }));
  }
}

@Component
struct ReaderImagePage {
  page: ReaderVirtualPage = EMPTY_READER_VIRTUAL_PAGE;
  @Prop @Watch('onLayoutChange') layout: ReaderLayout = new ReaderLayout();
  @Prop viewport: number = 1;
  @Prop vertical: boolean = false;
  @Prop sharedZoom: number = 1;
  @Prop slideX: number = 0;
  @Prop translating: boolean = false;
  @Prop translations: MangaPage[] = [];
  @Prop fineRegions: MangaRegion[] = [];
  @Prop fineJobId: string = '';
  @Prop fineLanguage: string = '';
  @State private shape: number = 0.75;
  @State private enhanced?: image.PixelMap = undefined;
  @State private enhancedHdr: boolean = false;
  @State private artCrop?: ReaderArtCrop = undefined;
  @State private enhancementStatus: string = '';
  private renderToken: number = 0;
  private displayedToken: number = 0;
  private renderTimer: number = -1;
  private feedbackTimer: number = -1;
  private originalWidth: number = 0;
  private originalHeight: number = 0;
  private geometryKey: string = '';
  private effectKey: string = '';
  onAspect: (index: number, ratio: number) => void = (_index: number, _ratio: number): void => {};
  onLongPress: (index: number) => void = (_index: number): void => {};
  onStep: (next: boolean) => void = (_next: boolean): void => {};
  @Prop @Watch('onSelectionChanged') selected: boolean = false;
  @Prop @Watch('updateFit') fitContain: boolean = true;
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
    if (this.layout) {
      // A cached page keeps its loaded source across an unmount but releases
      // its derived bitmap, so no new Image.onComplete will be delivered.
      this.effectKey = '';
      this.onLayoutChange();
    }
    this.startLoad(true);
  }

  aboutToDisappear(): void {
    this.loadGeneration++;
    if (this.layout) this.dropArt();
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
    if (this.layout) {
      if (!this.selected) this.zoom.reset();
      this.scheduleArt();
    }
  }

  private onLayoutChange(): void {
    const geometry = this.layout.scaling + '/' + this.layout.start + '/' + this.layout.fixedScale;
    if (geometry !== this.geometryKey) {
      this.geometryKey = geometry;
      this.zoom.configure(this.layout.scaling, this.layout.start, this.layout.fixedScale);
      this.releaseZoom();
    }
    const effects = [this.layout.crop, this.layout.superResolution, this.layout.hdr].join('/') + '/' +
      this.layout.sharpness + (this.layout.hdr && this.canDisplayHdr() ?
      '/' + [this.layout.brightness, this.layout.contrast, this.layout.exposure].join('/') : '');
    if (effects !== this.effectKey) {
      this.effectKey = effects;
      this.scheduleArt();
    }
  }

  private cancelArt(): void {
    this.renderToken++;
    clearTimeout(this.renderTimer);
    clearTimeout(this.feedbackTimer);
    this.enhancementStatus = '';
  }

  private displayArt(result?: ReaderArtResult): void {
    const previous = this.enhanced;
    this.displayedToken = this.renderToken;
    this.enhancedHdr = result?.hdr ?? false;
    this.artCrop = result?.crop;
    this.enhanced = result?.bitmap;
    const width = result ? result.naturalWidth : this.originalWidth;
    const height = result ? result.naturalHeight : this.originalHeight;
    if (width > 0 && height > 0) {
      this.zoom.setRenderedSize(width, height);
      this.releaseIfUnzoomed();
      // Keep a cropped strip row's height while off screen to avoid moving
      // the next page. Turning off crop must restore even cached rows.
      if (result || this.selected || !this.layout.continuous || !this.layout.crop) this.shape = width / height;
    }
    if (previous && previous !== this.enhanced) setTimeout(() => { void releaseReaderMap(previous); }, 200);
  }

  private dropArt(): void {
    this.cancelArt();
    this.displayArt();
  }

  private showArtFeedback(message: string): void {
    clearTimeout(this.feedbackTimer);
    this.enhancementStatus = message;
    this.feedbackTimer = setTimeout(() => { this.enhancementStatus = ''; }, 3000);
  }

  private canDisplayHdr(): boolean {
    try {
      const name = this.getUIContext().getWindowName();
      if (!name) return true;
      const id = window.findWindow(name).getWindowProperties().displayId;
      return display.getDisplayByIdSync(id).hdrFormats.some((format: hdrCapability.HDRFormat) =>
        format !== hdrCapability.HDRFormat.NONE);
    } catch (_) {
      // An unreported display capability is inconclusive. ImageKit still
      // checks that the resulting PixelMap carries real HDR metadata.
      return true;
    }
  }

  private scheduleArt(): void {
    if (!this.selected || !this.imageReady || !readerEffectsEnabled(this.layout)) {
      this.dropArt();
      return;
    }
    // Keep the previous output on screen while dragging a slider. Every job
    // receives a snapshot, so it never merges two different slider positions.
    this.cancelArt();
    const options = copyReaderLayout(this.layout);
    const token = this.renderToken;
    this.renderTimer = setTimeout(() => {
      const messages: string[] = [];
      if (options.hdr && !this.canDisplayHdr()) {
        options.hdr = false;
        messages.push('当前屏幕不支持 HDR，已使用标准动态范围');
        if (!readerEffectsEnabled(options)) {
          this.displayArt();
          this.showArtFeedback(messages[0]);
          return;
        }
      }
      this.feedbackTimer = setTimeout(() => {
        if (token === this.renderToken) this.enhancementStatus = '正在处理图像…';
      }, 450);
      prepareReaderArt(this.imageUrl, options, () => token === this.renderToken, (message: string) => {
        messages.push(message);
      }).then((result?: ReaderArtResult) => {
        if (token !== this.renderToken) {
          void releaseReaderMap(result?.bitmap);
          return;
        }
        clearTimeout(this.feedbackTimer);
        this.enhancementStatus = '';
        this.displayArt(result);
        if (messages.length) this.showArtFeedback(messages.join(' · '));
      }).catch(() => {
        if (token !== this.renderToken) return;
        this.dropArt();
        this.showArtFeedback('图像增强不可用，显示原图');
      });
    }, 110);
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
    if (this.onAspect && width > 0 && height > 0) {
      this.originalWidth = width;
      this.originalHeight = height;
      this.shape = width / height;
      this.onAspect(this.page.pageIndex, this.shape);
    }
    this.releaseIfUnzoomed();
  }

  private handleTap(event: GestureEvent, doubleTap: boolean): void {
    const finger = event.fingerInfos?.[0] ?? event.fingerList[0];
    if (!finger) {
      return;
    }
    if (!doubleTap) {
      this.onPageTap(finger.localX, this.layout?.continuous ? finger.globalY : finger.localY);
    } else if (this.imageReady) {
      if (this.layout && this.layout.doubleTap !== 0) {
        if (this.layout.doubleTap === 1) this.onStep(true);
        if (this.layout.doubleTap === 2) this.onLongPress(this.page.pageIndex);
        return;
      }
      if (this.layout?.continuous) return;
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
    if (this.layout) this.scheduleArt();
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
      .colorFilter(readerToneFilter(this.layout))
      // The list row already has its scaled height. Keep the hit surface the
      // width of the viewport and apply the matching horizontal zoom here.
      .objectFit(this.layout.continuous ? ImageFit.Fill : ImageFit.Contain)
      .interpolation((this.layout.continuous ? this.sharedZoom : this.zoom.scale) > 1 ?
        ImageInterpolation.High : ImageInterpolation.Medium)
      .draggable(false)
      .scale({ x: this.layout.continuous ? this.sharedZoom : this.zoom.scale, y: this.layout.continuous ? 1 : this.zoom.scale })
      .translate({ x: this.layout.continuous ? this.slideX : this.zoom.x, y: this.layout.continuous ? 0 : this.zoom.y })
      .backgroundColor('#FFFFFF')
      .opacity(this.imageReady && !this.enhanced ? 1 : 0)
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
  private EnhancedImage(bitmap: image.PixelMap): void {
    Image(bitmap)
      .width('100%').height('100%').draggable(false)
      .colorFilter(readerToneFilter(this.layout, this.enhancedHdr))
      .objectFit(this.layout.continuous ? ImageFit.Fill : ImageFit.Contain)
      .autoResize(false)
      .interpolation((this.layout.continuous ? this.sharedZoom : this.zoom.scale) > 1 ?
        ImageInterpolation.High : ImageInterpolation.Medium)
      .dynamicRangeMode(this.enhancedHdr ? DynamicRangeMode.HIGH : DynamicRangeMode.STANDARD)
      .scale({ x: this.layout.continuous ? this.sharedZoom : this.zoom.scale, y: this.layout.continuous ? 1 : this.zoom.scale })
      .translate({ x: this.layout.continuous ? this.slideX : this.zoom.x, y: this.layout.continuous ? 0 : this.zoom.y })
      .onError(() => {
        if (bitmap !== this.enhanced) return;
        this.displayArt();
        this.showArtFeedback('图像增强不可用，显示原图');
      })
      .transition(TransitionEffect.OPACITY.animation({ duration: 120 }));
  }

  private translatedRegions(): MangaRegion[] {
    if (this.fineRegions.length) return this.fineRegions;
    const match = this.translations.find((item: MangaPage) =>
      item.matches(this.page.pageIndex, this.page.generation, this.imageUrl));
    return match?.regions ?? [];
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
            .height(36)
            .fontSize(14)
            .fontColor('#FFFFFF')
            .backgroundColor('#B42318')
            .borderRadius(18)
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
      .borderRadius(18)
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
      }
      if (this.enhanced) {
        // A builder parameter is passed by value. Give each completed render
        // its own Image, including updates that never hide the old one.
        ForEach([this.enhanced], (bitmap: image.PixelMap) => {
          this.EnhancedImage(bitmap);
        }, (_bitmap: image.PixelMap) => String(this.displayedToken));
      }
      if (this.imageReady && this.selected && this.translatedRegions().length > 0) {
        // Strip rows already grow vertically during a pinch. Draw on a canvas
        // at the unzoomed height and scale both axes so glyphs keep their shape.
        MangaOverlay({
          regions: this.translatedRegions(), aspect: this.shape, crop: this.artCrop, fill: this.layout.continuous,
          finePage: this.fineRegions.length ? this.fineJobId + '/' + this.page.generation + '/' + this.page.pageIndex : '',
          sourceUri: this.imageUrl, language: this.fineLanguage,
          viewBrightness: this.layout.brightness, viewContrast: this.layout.contrast, viewExposure: this.layout.exposure
        })
          .width('100%')
          .height(this.layout.continuous ? this.viewport / this.shape : '100%')
          .scale({ x: this.layout.continuous ? this.sharedZoom : this.zoom.scale,
            y: this.layout.continuous ? this.sharedZoom : this.zoom.scale })
          .translate({ x: this.layout.continuous ? this.slideX : this.zoom.x, y: this.layout.continuous ? 0 : this.zoom.y })
          .hitTestBehavior(HitTestMode.None);
      }
      if (this.enhancementStatus && !this.translating) {
        ReaderProcessingNotice({
          message: this.enhancementStatus,
          busy: this.enhancementStatus === '正在处理图像…'
        });
      }

      this.LoadingState();
    }
    .width('100%')
    .height(this.layout.continuous ? this.viewport * this.sharedZoom / this.shape : '100%')
    .backgroundColor('#FFFFFF')
    .clip(true)
    .onAreaChange((_old: Area, area: Area) => {
      this.zoom.setViewport(Number(area.width), Number(area.height));
      this.releaseIfUnzoomed();
    })
    .onDisAppear(() => this.releaseZoom())
    .onGestureJudgeBegin((info: GestureInfo, event: BaseGestureEvent) => {
      if (info.type === GestureControl.GestureType.PAN_GESTURE) {
        if (this.layout.continuous || !this.zoom.canPan()) return GestureJudgeResult.REJECT;
        const pan = event as PanGestureEvent;
        const paging = this.vertical ? Math.abs(pan.offsetY) > Math.abs(pan.offsetX) :
          Math.abs(pan.offsetX) > Math.abs(pan.offsetY);
        if (paging && !this.zoom.canPanAxis(this.vertical) && !this.zoom.isZoomed()) {
          return GestureJudgeResult.REJECT;
        }
      }
      if (info.type === GestureControl.GestureType.PINCH_GESTURE && (this.layout.continuous || !this.imageReady)) {
        return GestureJudgeResult.REJECT;
      }
      return GestureJudgeResult.CONTINUE;
    })
    .gesture(
      GestureGroup(GestureMode.Exclusive,
        LongPressGesture({ repeat: false, duration: 460 })
          .onAction(() => this.onLongPress(this.page.pageIndex)),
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
          .onActionUpdate((event: GestureEvent) => this.zoom.pan(event.offsetX, event.offsetY))
          .onActionEnd((event: GestureEvent) => {
            const step = this.zoom.edgeDrag(event.offsetX, event.offsetY, this.vertical);
            if (step !== 0) this.onStep(this.layout.direction === '1' ? step > 0 : step < 0);
          }),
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
  @Prop floatingControlWidth: number = 0;
  @Prop safeBottom: number = 0;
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
  @BuilderParam floatingContent: () => void = this.EmptySlot;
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
      if (this.floatingControlWidth > 0) {
        ReaderFloatingMaterial({ content: this.floatingContent })
          .width(this.floatingControlWidth).height(68)
          .position({ right: 4, bottom: 4 + (this.shouldDisplayBottomBar() ?
            Math.max(this.safeBottom, this.bottomBarMeasuredHeight) : this.safeBottom) })
          .animation({ duration: READER_CHROME_ANIMATION_DURATION_MS, curve: Curve.EaseOut });
      }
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
