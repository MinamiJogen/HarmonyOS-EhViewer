import {
  DOWNLOAD_STATUS_DELETED,
  DOWNLOAD_STATUS_DONE,
  DOWNLOAD_STATUS_DOWNLOADING,
  DOWNLOAD_STATUS_FAILED,
  DOWNLOAD_STATUS_PAUSED,
  DOWNLOAD_STATUS_QUEUED,
  DownloadQueueItem
} from './DownloadModels';
import { LengthMetrics } from '@kit.ArkUI';
import { ImmersiveTitleSurface } from '../components/ImmersiveTitleSurface';
import { SystemLoadingBlock } from '../components/SystemLoadingBlock';
import {
  downloadCardPadding, downloadCompact, downloadToolbarHeight, DOWNLOAD_BOTTOM_GAP, DOWNLOAD_SECTION_GAP,
  DOWNLOAD_TOOLBAR_GAP, DOWNLOAD_TOOLBAR_ROW, DOWNLOAD_MENU_DIAMETER, DOWNLOAD_MENU_OFFSET, DOWNLOAD_MENU_TARGET
} from './DownloadLayout';
import {
  WATERFALL_COLUMN_GAP,
  WATERFALL_ROW_GAP,
  WaterfallPinchHandler,
  waterfallCoverHeight,
  waterfallTemplate
} from '../components/WaterfallLayout';
import { DownloadedGalleryCover } from './DownloadedGalleryCover';
import { feedbackTransition, listItemTransition } from '../styles/Transitions';
import {
  IMMERSIVE_INLINE_MATERIAL, IMMERSIVE_INLINE_SELECTED_MATERIAL,
  IMMERSIVE_MENU_MATERIAL, IMMERSIVE_SEARCH_FIELD_MATERIAL, IMMERSIVE_SHEET_MATERIAL
} from '../styles/ImmersiveMaterials';
import {
  bookKey, DownloadBookTags, DownloadListFilter, DownloadPageLookup, downloadReadingState, filterDownloads,
  DOWNLOAD_QUEUE_FILTERS, DOWNLOAD_READ_FILTERS, DOWNLOAD_SHELF_SORTS,
  projectDownloads, reorderDownloads
} from './DownloadLibrary';

export const DOWNLOAD_VIEW_DOWNLOADED: string = 'downloaded';
export const DOWNLOAD_VIEW_ACTIVE: string = 'active';

export type DownloadQueueCommand = () => void;
export type DownloadQueueTextChange = (value: string) => void;
export type DownloadQueueItemAction = (item: DownloadQueueItem) => void;
export type DownloadQueueItemBooleanResolver = (item: DownloadQueueItem) => boolean;
export type DownloadQueueItemNumberResolver = (item: DownloadQueueItem) => number;
export type DownloadQueueItemStringResolver = (item: DownloadQueueItem) => string;
export type DownloadQueueStringResolver = (value: string) => string;
export type DownloadQueueBooleanResolver = () => boolean;
export type DownloadQueueLabelResolver = () => string;
export type DownloadQueueSymbolResolver = () => Resource;

@Component
export struct DownloadQueueView {
  @Prop @Watch('handleItemsChanged') items: DownloadQueueItem[] = [];
  @Prop viewMode: string = DOWNLOAD_VIEW_DOWNLOADED;
  @Prop @Watch('resetView') isCurrent: boolean = true;
  @Prop @Watch('showShelfFilters') filterSignal: number = 0;
  @Prop @Watch('showShelfManagement') manageSignal: number = 0;
  @Prop managerStatus: string = '下载器空闲';
  @Prop downloadRootText: string = '';
  @Prop revision: number = 0;
  downloadedScroller: Scroller = new Scroller();
  @Prop activeLoading: boolean = false;
  activeScroller: Scroller = new Scroller();
  @Prop contentTopInset: number = 0;
  @Prop contentBottomInset: number = 0;
  @Prop contentWidth: number = 0;
  @Prop largeCards: boolean = false;
  onPinch: WaterfallPinchHandler = (_event: GestureEvent, _flow: Scroller): void => {};
  private readonly flowScroller: Scroller = new Scroller();
  @State private itemsByKey: Map<string, DownloadQueueItem> = new Map();
  @Prop groups: string[] = [];
  @Prop @Watch('rebuildTags') tagEntries: DownloadBookTags[] = [];
  @Prop queueKeys: string[] = [];
  @Prop sort: number = 0;
  @Prop showReadingStatus: boolean = true;
  @Prop fineRevision: number = 0;
  @Prop checkingUpdate: string = '';
  @Prop @Watch('reconcileSelection') progressRevision: number = 0;
  @State private query: string = '';
  @State private group: string = '';
  @State private tag: string = '';
  @State private filter: number = 0;
  @State private editing: boolean = false;
  @State private selected: string[] = [];
  @State private tagMap: Map<string, string[]> = new Map();
  @State private tagChoices: string[] = [];
  @State private sheetVisible: boolean = false;
  @State private sheet: string = '';
  @State private draft: string = '';
  @State private targetGroup: string = '';
  @State private editKeys: string[] = [];
  @State private movableKeys: string[] = [];
  pageFor: DownloadPageLookup = (_item: DownloadQueueItem): number => 0;
  onRead: DownloadQueueItemAction = (_item: DownloadQueueItem): void => {};
  fineLabelForItem: DownloadQueueItemStringResolver = (_item: DownloadQueueItem): string => '精翻';
  onFine: (item: DownloadQueueItem, order: string[]) => void = (_item: DownloadQueueItem, _order: string[]): void => {};
  onRepair: DownloadQueueItemAction = (_item: DownloadQueueItem): void => {};
  onExport: DownloadQueueItemAction = (_item: DownloadQueueItem): void => {};
  onUpdate: DownloadQueueItemAction = (_item: DownloadQueueItem): void => {};
  onLibraryAction: (action: string, keys: string[], value: string) => void =
    (_action: string, _keys: string[], _value: string): void => {};

  imageUrlForCover: DownloadQueueStringResolver = (value: string): string => value;
  siteDisplayNameForItem: DownloadQueueItemStringResolver = (item: DownloadQueueItem): string => item.site;
  statusLabelForItem: DownloadQueueItemStringResolver = (_item: DownloadQueueItem): string => '等待';
  statusColorForItem: DownloadQueueItemStringResolver = (_item: DownloadQueueItem): string => '#C86B8C';
  progressRatioForItem: DownloadQueueItemNumberResolver = (_item: DownloadQueueItem): number => 0;
  progressTextForItem: DownloadQueueItemStringResolver = (_item: DownloadQueueItem): string => '0 页';
  speedTextForItem: DownloadQueueItemStringResolver = (_item: DownloadQueueItem): string => '--';
  remainingTextForItem: DownloadQueueItemStringResolver = (_item: DownloadQueueItem): string => '--';
  isItemRunning: DownloadQueueItemBooleanResolver = (_item: DownloadQueueItem): boolean => false;
  isItemQueued: DownloadQueueItemBooleanResolver = (_item: DownloadQueueItem): boolean => false;

  onViewModeChange: DownloadQueueTextChange = (_value: string): void => {};
  onOpenDownloadDirectory: DownloadQueueCommand = (): void => {};
  onStartItem: DownloadQueueItemAction = (_item: DownloadQueueItem): void => {};
  onPauseItem: DownloadQueueItemAction = (_item: DownloadQueueItem): void => {};
  onOpenItemDetail: DownloadQueueItemAction = (_item: DownloadQueueItem): void => {};
  onRemoveItem: DownloadQueueItemAction = (_item: DownloadQueueItem): void => {};

  aboutToAppear(): void {
    this.handleItemsChanged();
    this.rebuildTags();
  }

  private resetView(): void {
    if (this.isCurrent) return;
    this.clearFilters();
    this.endEditing();
    this.sheetVisible = false;
    this.sheet = '';
    this.targetGroup = '';
    this.movableKeys = [];
  }

  private clearFilters(): void {
    this.query = '';
    this.filter = 0;
    this.group = '';
    this.tag = '';
  }

  private rebuildTags(): void {
    const tags = new Set<string>();
    const index = new Map<string, string[]>();
    for (const item of this.tagEntries) {
      index.set(item.key, item.tags);
      for (const tag of item.tags) tags.add(tag);
    }
    this.tagMap = index;
    this.tagChoices = Array.from(tags).sort();
    if (!tags.has(this.tag)) this.tag = '';
    this.reconcileSelection();
  }

  private currentFilter(): DownloadListFilter {
    return {
      query: this.query, label: this.group, tag: this.tag, status: this.filter,
      sort: this.sort, completed: this.viewMode === DOWNLOAD_VIEW_DOWNLOADED
    };
  }

  private projected(): DownloadQueueItem[] {
    this.progressRevision;
    return projectDownloads(this.items, this.currentFilter(), this.queueKeys, this.tagMap, this.pageFor);
  }

  private read(item: DownloadQueueItem): void {
    this.onLibraryAction('readingOrder', this.projected().map(bookKey), '');
    this.onRead(this.latestItem(item));
  }

  private fineMenuLabel(item: DownloadQueueItem): string {
    // The download itself does not change when a translation finishes.
    void this.fineRevision;
    return this.fineLabelForItem(this.latestItem(item));
  }

  private randomBook(): void {
    const choices = this.projected();
    if (choices.length > 0) this.read(choices[Math.floor(Math.random() * choices.length)]);
  }

  private shelfToolsAvailable(): boolean {
    return this.isCurrent && this.viewMode === DOWNLOAD_VIEW_DOWNLOADED && !this.activeLoading &&
      this.downloadedItems().length > 0;
  }

  private showShelfFilters(): void {
    if (!this.shelfToolsAvailable()) return;
    this.openSheet('filters');
  }

  private showShelfManagement(): void {
    if (!this.shelfToolsAvailable()) return;
    // The title stays visible when the search row has scrolled out of view.
    const color = $r('sys.color.font_primary');
    this.getUIContext().getPromptAction().showActionMenu({
      systemMaterial: IMMERSIVE_MENU_MATERIAL,
      buttons: this.projected().length ? [
        { text: '管理分组', color },
        { text: '多选管理', color },
        { text: '随机阅读', color }
      ] : [{ text: '管理分组', color }]
    }, (error, result) => {
      if (error || !this.shelfToolsAvailable()) return;
      if (result.index === 0) {
        this.openSheet('groups');
      } else if (result.index === 1 && this.projected().length) {
        this.downloadedScroller.scrollEdge(Edge.Top);
        this.beginSelection();
      } else if (result.index === 2) {
        this.randomBook();
      }
    });
  }

  private beginSelection(): void {
    this.getUIContext().animateTo({ duration: 180, curve: Curve.EaseOut }, (): void => {
      this.editing = true;
    });
  }

  private progressText(item: DownloadQueueItem): string {
    this.progressRevision;
    const page = this.pageFor(item);
    const state = downloadReadingState(item, page);
    return state === 2 ? page.toString() + ' / ' + Math.max(item.total, item.pages).toString() : DOWNLOAD_READ_FILTERS[state];
  }

  private groupText(item: DownloadQueueItem): string {
    const tags = this.tagMap.get(this.itemRenderKey(item)) || [];
    return [this.latestItem(item).label, ...tags].join(' · ');
  }

  private endEditing(): void {
    this.editKeys = [];
    this.draft = '';
    this.selected = [];
    this.editing = false;
  }

  private toggleSelection(item: DownloadQueueItem): void {
    const key = this.itemRenderKey(item);
    this.getUIContext().animateTo({ duration: 170, curve: Curve.EaseOut }, (): void => {
      this.editing = true;
      this.selected = this.selected.includes(key) ? this.selected.filter((value: string) => value !== key) :
        [...this.selected, key];
    });
  }

  private reconcileSelection(): void {
    const editingBooks = this.sheetVisible && (this.sheet === 'tags' || this.sheet === 'move');
    if (!this.editing && !this.selected.length && !editingBooks) return;
    // Worker and route updates may change filter membership without changing tabs.
    const visible = new Set<string>(filterDownloads(this.items, this.currentFilter(), this.tagMap, this.pageFor).map(bookKey));
    if (editingBooks && (!this.editKeys.length || this.editKeys.some((key: string): boolean => !visible.has(key)))) {
      // Never convert a multi-book tag operation into a single-book replacement.
      this.sheetVisible = false;
      this.editKeys = [];
      this.draft = '';
    }
    const remaining = this.selected.filter((key: string): boolean => visible.has(key));
    if (remaining.length !== this.selected.length) {
      this.selected = remaining;
      if (!remaining.length) this.editing = false;
    }
    if (!visible.size) this.editing = false;
  }

  private perform(action: string, value: string = ''): void {
    if (action === 'move' || action === 'tags' || action === 'addTags' || action === 'removeTags') {
      this.reconcileSelection();
      if (!this.sheetVisible || this.sheet !== (action === 'move' ? 'move' : 'tags') || !this.editKeys.length) return;
    }
    this.onLibraryAction(action, this.editKeys.slice(), value);
    this.sheetVisible = false;
    this.endEditing();
  }

  private bulk(action: string): void {
    this.reconcileSelection();
    if (this.selected.length === 0) return;
    this.onLibraryAction(action, this.selected.slice(), '');
    this.endEditing();
  }

  private openSheet(kind: string, item?: DownloadQueueItem): void {
    this.editKeys = item ? [this.itemRenderKey(item)] : this.selected.slice();
    this.draft = kind === 'tags' && this.editKeys.length === 1 ?
      (this.tagMap.get(this.editKeys[0]) || []).join('，') : '';
    this.targetGroup = this.group || '默认';
    this.sheet = kind;
    if (kind === 'queue') {
      this.movableKeys = this.queueKeys.filter((key: string): boolean => {
        const entry = this.itemsByKey.get(key);
        return !!entry && !this.isItemRunning(entry);
      });
    }
    this.sheetVisible = true;
  }

  private moveQueue(from: number, to: number): void {
    this.movableKeys = reorderDownloads(this.movableKeys, from, to);
    this.onLibraryAction('order', this.movableKeys.slice(), '');
  }

  private filterOptions(): string[] {
    return this.viewMode === DOWNLOAD_VIEW_ACTIVE ? DOWNLOAD_QUEUE_FILTERS : DOWNLOAD_READ_FILTERS;
  }

  private sheetTitle(): string {
    switch (this.sheet) {
      case 'queue': return '调整下载顺序';
      case 'move': return '移动到分组';
      case 'tags': return '编辑标签';
      case 'groups': return '管理分组';
      default: return '筛选与排序';
    }
  }

  private handleItemsChanged(): void {
    const nextItemsByKey: Map<string, DownloadQueueItem> = new Map();
    for (const item of this.items) {
      nextItemsByKey.set(this.itemRenderKey(item), item);
    }
    this.itemsByKey = nextItemsByKey;
    if (this.sheetVisible && this.sheet === 'queue') {
      const remaining = this.movableKeys.filter((key: string): boolean => {
        const entry = nextItemsByKey.get(key);
        return !!entry && entry.status !== DOWNLOAD_STATUS_DONE && entry.status !== DOWNLOAD_STATUS_DELETED &&
          !this.isItemRunning(entry);
      });
      if (remaining.length !== this.movableKeys.length) this.movableKeys = remaining;
    }
    this.reconcileSelection();
  }

  private latestItem(item: DownloadQueueItem): DownloadQueueItem {
    // Stable ForEach keys retain their initial item closure. Resolve current
    // snapshots without remounting cards on status or progress updates.
    return this.itemsByKey.get(this.itemRenderKey(item)) || item;
  }

  private activeItems(): DownloadQueueItem[] {
    return this.items.filter((item: DownloadQueueItem) =>
      item.status !== DOWNLOAD_STATUS_DONE && item.status !== DOWNLOAD_STATUS_DELETED);
  }

  private activeProgressItems(): DownloadQueueItem[] {
    return this.activeItems();
  }

  private downloadedItems(): DownloadQueueItem[] {
    return this.items.filter((item: DownloadQueueItem) => item.status === DOWNLOAD_STATUS_DONE);
  }

  private clampRatio(value: number): number {
    if (!Number.isFinite(value)) {
      return 0;
    }
    if (value < 0) {
      return 0;
    }
    if (value > 1) {
      return 1;
    }
    return value;
  }

  private progressBaseForItem(item: DownloadQueueItem): number {
    return Math.max(item.total, item.pages, Math.ceil(item.downloaded), 1);
  }

  private totalProgressPages(): number {
    let total = 0;
    for (const item of this.activeProgressItems()) {
      total += this.progressBaseForItem(item);
    }
    return total;
  }

  private totalCompletedPages(): number {
    let total = 0;
    for (const item of this.activeProgressItems()) {
      total += Math.floor(this.clampRatio(this.progressRatioForItem(item)) * this.progressBaseForItem(item));
    }
    return total;
  }

  private totalProgressRatio(): number {
    const total = this.totalProgressPages();
    if (total <= 0) {
      return 0;
    }
    return this.clampRatio(this.totalCompletedPages() / total);
  }

  private totalProgressPercent(): number {
    return Math.round(this.totalProgressRatio() * 100);
  }

  private itemProgressPercent(item: DownloadQueueItem): number {
    return Math.round(this.clampRatio(this.progressRatioForItem(item)) * 100);
  }

  private itemRenderKey(item: DownloadQueueItem): string {
    return `${item.site}-${item.gid}`;
  }

  private refreshAwareNumber(value: number): number {
    return this.revision >= 0 ? value : value;
  }

  private refreshAwareText(value: string): string {
    return this.revision >= 0 ? value : value;
  }

  private itemProgressPercentLive(item: DownloadQueueItem): number {
    return this.refreshAwareNumber(this.itemProgressPercent(this.latestItem(item)));
  }

  private itemStatusLabelLive(item: DownloadQueueItem): string {
    return this.refreshAwareText(this.statusLabelForItem(this.latestItem(item)));
  }

  private itemSiteAndQualityLive(item: DownloadQueueItem): string {
    const current = this.latestItem(item);
    const quality = current.imageQuality === 'original' ? '原图' :
      (current.imageQuality === 'compressed' ? '压缩图' : '');
    return this.refreshAwareText(`${this.siteDisplayNameForItem(current)}${quality.length > 0 ? ` · ${quality}` : ''}`);
  }

  private itemStatusColorLive(item: DownloadQueueItem): string {
    return this.refreshAwareText(this.statusColorForItem(this.latestItem(item)));
  }

  private itemProgressTextLive(item: DownloadQueueItem): string {
    return this.refreshAwareText(this.progressTextForItem(this.latestItem(item)));
  }

  private itemSpeedTextLive(item: DownloadQueueItem): string {
    return this.refreshAwareText(this.speedTextForItem(this.latestItem(item)));
  }

  private itemRemainingTextLive(item: DownloadQueueItem): string {
    return this.refreshAwareText(this.remainingTextForItem(this.latestItem(item)));
  }

  private itemActionTextLive(item: DownloadQueueItem): string {
    const currentItem = this.latestItem(item);
    const text = currentItem.error.length > 0 ? currentItem.error :
      (currentItem.lastAction.length > 0 ? currentItem.lastAction : currentItem.queuedAt);
    return this.refreshAwareText(text);
  }

  private itemActionColorLive(item: DownloadQueueItem): ResourceColor {
    return this.refreshAwareText(this.latestItem(item).error).length > 0 ?
      $r('sys.color.ohos_id_color_warning') : $r('sys.color.font_secondary');
  }

  private itemActionKindLive(item: DownloadQueueItem): string {
    return this.latestItem(item).error.length > 0 ? 'error' : 'action';
  }

  private shouldPauseItem(item: DownloadQueueItem): boolean {
    const currentItem = this.latestItem(item);
    return this.refreshAwareNumber(
      this.isItemRunning(currentItem) || this.isItemQueued(currentItem) ? 1 : 0) === 1;
  }

  private itemCommandLabel(item: DownloadQueueItem): string {
    if (this.shouldPauseItem(item)) {
      return '暂停';
    }
    const currentItem = this.latestItem(item);
    if (currentItem.status === DOWNLOAD_STATUS_FAILED) {
      return '重试';
    }
    if (currentItem.status === DOWNLOAD_STATUS_PAUSED || currentItem.status === DOWNLOAD_STATUS_DOWNLOADING ||
      currentItem.downloaded > 0) {
      return '继续';
    }
    return '开始';
  }

  // Device support does not extend systemMaterial to ordinary content nodes.
  // Always supply theme fills; the native title controls can override those fills.
  private controlBackground(): ResourceColor {
    return $r('sys.color.comp_background_tertiary');
  }

  private cardBackground(): ResourceColor {
    return $r('sys.color.comp_background_primary');
  }

  private filtersActive(): boolean {
    return this.filter > 0 || this.group.length > 0 || this.tag.length > 0;
  }

  @Builder
  private Pill(label: string, action: DownloadQueueCommand, danger: boolean = false): void {
    Button(label, { type: ButtonType.Capsule })
      .constraintSize({ minHeight: 42 })
      .padding({ left: 16, right: 16, top: 8, bottom: 8 })
      .fontSize(14)
      .fontColor(danger ? $r('sys.color.ohos_id_color_warning') : $r('sys.color.font_primary'))
      .backgroundColor(this.controlBackground())
      .shadow({ radius: 0 })
      .onClick(() => action());
  }

  @Builder
  private FilterChoice(label: string, choices: () => string[], selected: () => number,
    change: (index: number) => void): void {
    Row({ space: 12 }) {
      Text(label).fontSize(15).fontColor($r('sys.color.font_primary')).layoutWeight(1);
      Select(choices().map((name: string): SelectOption => {
        return { value: name };
      }))
        .constraintSize({ maxWidth: '70%' })
        .height(42)
        .selected(selected())
        .value(choices()[selected()] || choices()[0])
        .selectedOptionFontColor('#A85474')
        .backgroundColor(this.controlBackground())
        .systemMaterial(IMMERSIVE_INLINE_MATERIAL)
        .shadow({ radius: 0 })
        .menuSystemMaterial(IMMERSIVE_MENU_MATERIAL)
        .onSelect((index: number) => {
          this.getUIContext().animateTo({ duration: 200, curve: Curve.EaseOut }, (): void => change(index));
        });
    }
    .width('100%');
  }

  @Builder
  private FilterContent(): void {
    this.FilterChoice('分组', (): string[] => ['全部分组', ...this.groups],
      (): number => this.groups.indexOf(this.group) + 1,
      (index: number): void => { this.group = this.groups[index - 1] || ''; });
    if (this.tagChoices.length > 0) {
      this.FilterChoice('标签', (): string[] => ['全部标签', ...this.tagChoices],
        (): number => this.tagChoices.indexOf(this.tag) + 1,
        (index: number): void => { this.tag = this.tagChoices[index - 1] || ''; });
    }
    this.FilterChoice(this.viewMode === DOWNLOAD_VIEW_ACTIVE ? '任务状态' : '阅读进度',
      (): string[] => this.filterOptions(), (): number => this.filter,
      (index: number): void => { this.filter = index; });
    if (this.viewMode === DOWNLOAD_VIEW_DOWNLOADED) {
      this.FilterChoice('排列顺序', (): string[] => DOWNLOAD_SHELF_SORTS, (): number => this.sort,
        (index: number): void => { this.onLibraryAction('sort', [], index.toString()); });
    }
    Row({ space: 12 }) {
      this.Pill('清空筛选', (): void => this.clearFilters());
      this.Pill('管理分组', (): void => this.openSheet('groups'));
    }
    .width('100%');
  }

  @Builder
  private GroupContent(): void {
    this.FilterChoice('当前分组', (): string[] => this.groups,
      (): number => Math.max(0, this.groups.indexOf(this.targetGroup)),
      (index: number): void => {
        this.targetGroup = this.groups[index] || '默认';
        this.draft = '';
      });
    TextInput({ text: this.draft, placeholder: '输入新的分组名' })
      .height(44)
      .maxLength(32)
      .backgroundColor(this.controlBackground())
      .onChange((value: string) => { this.draft = value; });
    Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
      this.Pill('新建分组', (): void => {
        if (this.draft.trim()) this.perform('create', this.draft.trim());
      });
      if (this.targetGroup !== '默认') {
        this.Pill('重命名', (): void => {
          if (this.draft.trim()) {
            this.editKeys = [this.targetGroup];
            this.group = '';
            this.perform('rename', this.draft.trim());
          }
        });
        this.Pill('删除分组', (): void => {
          this.group = '';
          this.perform('deleteGroup', this.targetGroup);
        }, true);
      }
    }
    .width('100%');
    Text('删除分组后，组内作品移回默认分组，文件会保留。')
      .fontSize(13)
      .fontColor($r('sys.color.font_secondary'));
  }

  @Builder
  private TagContent(): void {
    TextInput({ text: this.draft, placeholder: '多个标签用逗号分隔' })
      .height(44)
      .maxLength(320)
      .backgroundColor(this.controlBackground())
      .onChange((value: string) => { this.draft = value; });
    if (this.editKeys.length === 1) {
      this.Pill('保存标签', (): void => this.perform('tags', this.draft));
    } else {
      Row({ space: 10 }) {
        this.Pill('批量添加', (): void => this.perform('addTags', this.draft));
        this.Pill('批量移除', (): void => this.perform('removeTags', this.draft), true);
      }
    }
    if (this.tagChoices.length > 0) {
      Text('常用标签').fontSize(14).fontColor($r('sys.color.font_secondary'));
      Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(8) } }) {
        ForEach(this.tagChoices, (tag: string) => {
          this.Pill(tag, (): void => { this.draft = this.draft ? this.draft + '，' + tag : tag; });
        }, (tag: string) => tag);
      }
    }
  }

  @Builder
  private OrderContent(): void {
    Text('当前下载会继续，已暂停的任务不会自动开始。')
      .fontSize(13)
      .fontColor($r('sys.color.font_secondary'))
      .padding({ left: 18, right: 18, bottom: 12 });
    List({ space: 8 }) {
      ForEach(this.movableKeys, (key: string) => {
        ListItem() {
          Row({ space: 12 }) {
            Text((this.movableKeys.indexOf(key) + 1).toString())
              .fontSize(16).fontColor($r('sys.color.font_primary')).fontWeight(FontWeight.Bold);
            Column({ space: 5 }) {
              Text(this.itemsByKey.get(key)?.title || key)
                .fontColor($r('sys.color.font_primary')).maxLines(2).fontSize(15);
              Text(this.itemsByKey.get(key)?.lastAction || '')
                .fontColor($r('sys.color.font_secondary')).fontSize(12).maxLines(1);
            }
            .layoutWeight(1)
            .alignItems(HorizontalAlign.Start);
            SymbolGlyph($r('sys.symbol.line_3_horizontal'))
              .fontSize(19).fontColor([$r('sys.color.font_secondary')]);
          }
          .width('100%')
          .padding(14)
          .borderRadius(16)
          .backgroundColor(this.controlBackground())
          .shadow({ radius: 0 });
        }
        .height(undefined);
      }, (key: string) => key)
      .onMove((from: number, to: number) => this.moveQueue(from, to));
    }
    .layoutWeight(1)
    .width('100%')
    .scrollBar(BarState.Off)
    .padding({ left: 12, right: 12 });
  }

  @Builder
  private LibrarySheet(): void {
    Column({ space: 12 }) {
      Row({ space: 12 }) {
        Text(this.sheetTitle()).fontSize(20).fontWeight(FontWeight.Bold)
          .fontColor($r('sys.color.font_primary')).layoutWeight(1);
        this.Pill('完成', (): void => { this.sheetVisible = false; });
      }
      .width('100%')
      .padding({ left: 18, right: 18, top: 16 });
      if (this.sheet === 'queue') {
        this.OrderContent();
      } else {
        Scroll() {
          Column({ space: 16 }) {
            if (this.sheet === 'move') {
              ForEach(this.groups, (label: string) => {
                Button(label)
                  .width('100%')
                  .height(44)
                  .fontColor($r('sys.color.font_primary'))
                  .backgroundColor(this.controlBackground())
                  .shadow({ radius: 0 })
                  .onClick(() => { this.perform('move', label); });
              }, (label: string) => label);
              TextInput({ text: this.draft, placeholder: '也可以输入新分组名' })
                .height(44)
                .maxLength(32)
                .backgroundColor(this.controlBackground())
                .onChange((value: string) => { this.draft = value; });
              this.Pill('新建并移动', (): void => {
                if (this.draft.trim()) this.perform('move', this.draft.trim());
              });
            } else if (this.sheet === 'groups') {
              this.GroupContent();
            } else if (this.sheet === 'tags') {
              this.TagContent();
            } else {
              this.FilterContent();
            }
          }
          .padding({ left: 18, right: 18, bottom: 28 })
          .width('100%')
          .alignItems(HorizontalAlign.Start)
          .transition(feedbackTransition());
        }
        .width('100%')
        .layoutWeight(1)
        .align(Alignment.Top)
        .scrollBar(BarState.Off)
        .edgeEffect(EdgeEffect.Spring);
      }
    }
    .width('100%')
    .height('100%');
  }

  @Builder
  private CardMenu(item: DownloadQueueItem): void {
    Menu() {
      MenuItem({ content: this.fineMenuLabel(item) })
        .onClick(() => this.onFine(this.latestItem(item), this.projected().map(bookKey)));
      if (item.token !== 'offline') {
        MenuItem({ content: '在线详情' })
          .onClick(() => this.onOpenItemDetail(this.latestItem(item)));
        MenuItem({ content: '检查新版' })
          .enabled(this.checkingUpdate.length === 0)
          .onClick(() => this.onUpdate(this.latestItem(item)));
        MenuItem({ content: '检查与修复缺页' })
          .onClick(() => this.onRepair(this.latestItem(item)));
      }
      MenuItem({ content: '移动分组' }).onClick(() => this.openSheet('move', item));
      MenuItem({ content: '编辑标签' }).onClick(() => this.openSheet('tags', item));
      MenuItem({ content: '导出本地书籍' }).onClick(() => this.onExport(this.latestItem(item)));
      MenuItem({ content: '多选' }).onClick(() => this.toggleSelection(item));
      MenuItem({ content: '移除…' }).onClick(() => this.onRemoveItem(this.latestItem(item)));
    }
  }

  @Builder
  private LibraryMenu(): void {
    Menu() {
      MenuItem({ content: '拖动排序' })
        .enabled(this.queueKeys.length > 1)
        .onClick(() => this.openSheet('queue'));
      MenuItem({ content: '管理分组' }).onClick(() => this.openSheet('groups'));
      MenuItem({ content: '多选管理' }).onClick(() => this.beginSelection());
    }
  }

  @Builder
  private SelectionTools(): void {
    Row({ space: 10 }) {
      Text('已选 ' + this.selected.length.toString())
        .layoutWeight(1)
        .fontSize(15)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('sys.color.font_primary'));
      this.Pill('全选', (): void => { this.selected = this.projected().map(bookKey); });
      this.Pill('完成', (): void => this.endEditing());
    }
    .width('100%')
    .transition(feedbackTransition());
    Flex({ wrap: FlexWrap.Wrap, space: { main: LengthMetrics.vp(10), cross: LengthMetrics.vp(10) } }) {
      if (this.viewMode === DOWNLOAD_VIEW_ACTIVE) {
        this.Pill('开始', (): void => this.bulk('start'));
        this.Pill('暂停', (): void => this.bulk('pause'));
      }
      this.Pill('移动分组', (): void => this.openSheet('move'));
      this.Pill('标签', (): void => this.openSheet('tags'));
      this.Pill('移除…', (): void => this.bulk('remove'), true);
    }
    .width('100%')
    .enabled(this.selected.length > 0)
    .opacity(this.selected.length > 0 ? 1 : 0.5)
    .transition(feedbackTransition());
  }

  @Builder
  private LibraryControls(): void {
    Button({ type: ButtonType.Circle }) {
      SymbolGlyph($r('sys.symbol.slider_horizontal_2_square'))
        .fontSize(20)
        .fontColor([this.filtersActive() ? Color.White : $r('sys.color.font_primary')]);
    }
    .width(DOWNLOAD_TOOLBAR_ROW).height(DOWNLOAD_TOOLBAR_ROW)
    .backgroundColor(this.filtersActive() ? '#A85474' : this.controlBackground())
    .systemMaterial(this.filtersActive() ? IMMERSIVE_INLINE_SELECTED_MATERIAL : IMMERSIVE_INLINE_MATERIAL)
    .shadow({ radius: 0 })
    .accessibilityText('筛选与排序')
    .onClick(() => this.openSheet('filters'));
    Button('管理', { type: ButtonType.Capsule })
      .height(DOWNLOAD_TOOLBAR_ROW)
      .padding({ left: 16, right: 16 })
      .fontSize(15)
      .fontColor($r('sys.color.font_primary'))
      .backgroundColor(this.controlBackground())
      .systemMaterial(IMMERSIVE_INLINE_MATERIAL)
      .shadow({ radius: 0 })
      .bindMenu(this.LibraryMenu(), { systemMaterial: IMMERSIVE_MENU_MATERIAL });
  }

  @Builder
  private TaskSummary(): void {
    Column({ space: 4 }) {
      Text(this.projected().length.toString() + ' 项 · ' +
        [this.group, this.tag, this.filter > 0 ? this.filterOptions()[this.filter] : '', '下载队列']
          .filter((value: string) => value.length > 0).join(' · '))
        .fontSize(13)
        .lineHeight(19)
        .fontColor($r('sys.color.font_secondary'))
        .maxLines(1)
        .textOverflow({ overflow: TextOverflow.Ellipsis });
      if (this.query || this.filtersActive()) {
        Text('清空筛选')
          .fontSize(14).lineHeight(19)
          .fontColor($r('sys.color.font_primary'))
          .responseRegion({ x: 0, y: -4, width: '100%', height: '150%' })
          .onClick(() => this.clearFilters());
      }
    }
    .layoutWeight(1)
    .alignItems(HorizontalAlign.Start)
    .padding({ left: 6 });
  }

  @Builder
  private LibraryToolbar(): void {
    Column({ space: DOWNLOAD_TOOLBAR_GAP }) {
      Row({ space: 10 }) {
        Search({ value: this.query, placeholder: '标题、上传者、语言、标签' })
          .layoutWeight(1)
          .height(DOWNLOAD_TOOLBAR_ROW)
          .textFont({ size: 15 })
          .fontColor($r('sys.color.font_primary'))
          .placeholderColor($r('sys.color.font_secondary'))
          .searchIcon({ size: 18, color: $r('sys.color.icon_primary') })
          .backgroundColor(this.controlBackground())
          .systemMaterial(IMMERSIVE_SEARCH_FIELD_MATERIAL)
          .shadow({ radius: 0 })
          .onChange((text: string) => {
            this.getUIContext().animateTo({ duration: 140, curve: Curve.EaseOut }, (): void => {
              this.query = text;
            });
          });
        if (this.viewMode === DOWNLOAD_VIEW_ACTIVE && !downloadCompact(this.contentWidth)) {
          this.LibraryControls();
        } else if (this.viewMode === DOWNLOAD_VIEW_DOWNLOADED && this.filtersActive()) {
          this.Pill('清空筛选', (): void => this.clearFilters());
        }
      }
      .width('100%')
      .height(DOWNLOAD_TOOLBAR_ROW);
      if (this.viewMode === DOWNLOAD_VIEW_ACTIVE && downloadCompact(this.contentWidth)) {
        Row({ space: 10 }) {
          this.TaskSummary();
          this.LibraryControls();
        }
        .width('100%')
        .height(DOWNLOAD_TOOLBAR_ROW)
        .transition(feedbackTransition());
      }
    }
    .width('100%');
  }

  @Builder
  private LibraryBar(): void {
    Column({ space: DOWNLOAD_TOOLBAR_GAP }) {
      if (this.editing) {
        this.SelectionTools();
      } else {
        ImmersiveTitleSurface({
          surfaceHeight: downloadToolbarHeight(this.contentWidth, this.viewMode === DOWNLOAD_VIEW_ACTIVE),
          content: (): void => {
            this.LibraryToolbar();
          }
        });
        if (this.viewMode === DOWNLOAD_VIEW_ACTIVE && !downloadCompact(this.contentWidth)) {
          Row() {
            this.TaskSummary();
          }
          .width('100%')
          .transition(feedbackTransition());
        }
      }
    }
    .width('100%')
    .padding(this.viewMode === DOWNLOAD_VIEW_DOWNLOADED && !this.editing ? { left: 4, right: 4 } :
      { left: this.contentWidth < 320 ? 12 : 16, right: this.contentWidth < 320 ? 12 : 16,
        top: this.editing ? 10 : 6, bottom: this.editing ? 10 : 4 })
    .borderRadius(22)
    .backgroundColor(this.editing ? this.cardBackground() : Color.Transparent)
    .bindSheet($$this.sheetVisible, this.LibrarySheet(), {
      mode: SheetMode.OVERLAY,
      width: this.contentWidth > 520 ? 520 : '100%',
      height: SheetSize.MEDIUM,
      detents: [SheetSize.MEDIUM, SheetSize.LARGE],
      scrollSizeMode: ScrollSizeMode.CONTINUOUS,
      systemMaterial: IMMERSIVE_SHEET_MATERIAL,
      onDisappear: () => this.reconcileSelection(),
      dragBar: true,
      enableFloatingDragBar: true,
      showClose: false,
      preferType: SheetType.BOTTOM
    });
  }


  @Builder
  private ActionButtonLabel(symbol: DownloadQueueSymbolResolver, label: DownloadQueueLabelResolver,
    primary: DownloadQueueBooleanResolver, animated: boolean): void {
    Row({ space: 8 }) {
      SymbolGlyph(symbol())
        .fontSize(18)
        .fontColor([primary() ? '#FFFFFF' : $r('sys.color.font_primary')]);
      Text(label())
        .layoutWeight(1)
        .fontSize(15)
        .fontWeight(FontWeight.Medium)
        .fontColor(primary() ? '#FFFFFF' : $r('sys.color.font_primary'))
        .textAlign(TextAlign.Center);
    }
    .width('100%')
    .justifyContent(FlexAlign.Center)
    .transition(animated ? listItemTransition() : TransitionEffect.IDENTITY);
  }

  @Builder
  private TextActionButton(symbol: DownloadQueueSymbolResolver, label: DownloadQueueLabelResolver,
    primary: DownloadQueueBooleanResolver, action: DownloadQueueCommand,
    enabled: DownloadQueueBooleanResolver = (): boolean => true, animated: boolean = false): void {
    // Evaluate getters in native nodes' observed updates. Primitive builder
    // arguments retain their first values when ForEach keeps the task card.
    Button({ type: ButtonType.Normal }) {
      Stack() {
        if (animated) {
          ForEach([label()], (visualLabel: string) => {
            this.ActionButtonLabel(symbol, (): string => visualLabel, primary, true);
          }, (visualLabel: string) => visualLabel);
        } else {
          this.ActionButtonLabel(symbol, label, primary, false);
        }
      }
      .width('100%');
    }
    .layoutWeight(1)
    .constraintSize({ minHeight: 48 })
    .padding({ left: 12, right: 12, top: 12, bottom: 12 })
    .backgroundColor(primary() ? '#A85474' : $r('sys.color.comp_background_tertiary'))
    .shadow({ radius: 0 })
    .animation({ duration: 160, curve: Curve.EaseOut })
    .borderRadius(12)
    .enabled(enabled())
    .accessibilityText(label())
    .onClick(() => {
      action();
    });
  }

  @Builder
  private TotalProgressBlock(): void {
    Column({ space: 16 }) {
      Row({ space: 12 }) {
        Column({ space: 6 }) {
          Text('下载总进度')
            .fontSize(18)
            .fontWeight(FontWeight.Bold)
            .fontColor($r('sys.color.font_primary'));
          Text(this.refreshAwareText(
            `${this.activeProgressItems().length} 个任务 · ${this.totalCompletedPages()}/${this.totalProgressPages()} 页`))
            .fontSize(13)
            .fontColor($r('sys.color.font_secondary'));
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
        Text(this.refreshAwareText(`${this.totalProgressPercent()}%`))
          .fontSize(28)
          .fontWeight(FontWeight.Bold)
          .fontColor($r('sys.color.font_primary'));
      }
      .width('100%')
      .alignItems(VerticalAlign.Center);
      Progress({ value: this.refreshAwareNumber(this.totalProgressPercent()), total: 100, type: ProgressType.Linear })
        .width('100%')
        .color('#C86B8C')
        .backgroundColor('rgba(128,128,136,0.16)')
        .style({ strokeWidth: 8 })
        .accessibilityText(this.refreshAwareText(`下载总进度 ${this.totalProgressPercent()}%`));
      if (this.managerStatus.length > 0) {
        Text(this.managerStatus)
          .maxLines(3)
          .lineHeight(20)
          .textOverflow({ overflow: TextOverflow.Ellipsis })
          .width('100%')
          .fontSize(13)
          .fontColor($r('sys.color.font_secondary'));
      }
    }
    .width('100%')
    .padding(downloadCardPadding(this.contentWidth))
    .alignItems(HorizontalAlign.Start)
    .borderRadius(20)
    .backgroundColor(this.cardBackground())
    .shadow({ radius: 0 });
  }

  @Builder
  private DownloadedCard(item: DownloadQueueItem): void {
    Column({ space: 10 }) {
      DownloadedGalleryCover({
        directory: this.latestItem(item).downloadDir,
        fallbackUrl: this.latestItem(item).cover,
        imageUrlForCover: this.imageUrlForCover,
        coverHeight: waterfallCoverHeight(item.pages, this.contentWidth, this.largeCards)
      });
      Text(item.title.length > 0 ? item.title : `${item.gid}`)
        .fontSize(15)
        .lineHeight(21)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('sys.color.font_primary'))
        .maxLines(2)
        .textOverflow({ overflow: TextOverflow.Ellipsis });
      if (item.titleJpn.length > 0 && item.titleJpn !== item.title) {
        Text(item.titleJpn)
          .fontSize(12)
          .fontColor($r('sys.color.font_secondary'))
          .maxLines(1);
      }
      Flex({ wrap: FlexWrap.Wrap, alignItems: ItemAlign.Center,
        space: { main: LengthMetrics.vp(8), cross: LengthMetrics.vp(6) } }) {
        Text(item.token === 'offline' ? '本地' : this.siteDisplayNameForItem(item))
          .fontSize(10)
          .fontColor($r('sys.color.font_primary'))
          .padding({ left: 7, right: 7, top: 3, bottom: 3 })
          .backgroundColor('rgba(200,107,140,0.14)')
          .borderRadius(9);
        Text(`${item.total > 0 ? item.total : item.pages}P`)
          .fontSize(12)
          .fontColor($r('sys.color.font_secondary'));
        if (item.imageQuality === 'original' || item.imageQuality === 'compressed') {
          Text(item.imageQuality === 'original' ? '原图' : '压缩图')
            .fontSize(12)
            .fontColor($r('sys.color.font_secondary'));
        }
      }
      .width('100%');
      if (this.groupText(item) && this.groupText(item) !== '默认') {
        Text(this.groupText(item))
          .fontSize(12).lineHeight(18).fontColor($r('sys.color.font_secondary')).maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
      }
      Row({ space: 5 }) {
        if (this.checkingUpdate === this.itemRenderKey(item)) {
          LoadingProgress().width(20).height(20).color('#A85474');
        }
        Text(this.editing ? this.selected.includes(this.itemRenderKey(item)) ? '已选' : '未选' :
          this.showReadingStatus ? this.progressText(item) : item.updatedAt.slice(0, 10))
          .layoutWeight(1).fontSize(13).fontColor($r('sys.color.font_primary')).maxLines(2)
          .textOverflow({ overflow: TextOverflow.Ellipsis });
        if (!this.editing) {
          Button({ type: ButtonType.Circle }) {
            Row({ space: 3 }) {
              Circle().width(3).height(3).fill($r('sys.color.font_secondary'));
              Circle().width(3).height(3).fill($r('sys.color.font_secondary'));
              Circle().width(3).height(3).fill($r('sys.color.font_secondary'));
            }
          }
          .width(DOWNLOAD_MENU_DIAMETER).height(DOWNLOAD_MENU_DIAMETER)
          .padding(0)
          .responseRegion({ x: DOWNLOAD_MENU_OFFSET, y: DOWNLOAD_MENU_OFFSET,
            width: DOWNLOAD_MENU_TARGET, height: DOWNLOAD_MENU_TARGET })
          .backgroundColor(this.controlBackground())
          .shadow({ radius: 0 })
          .accessibilityText('书籍操作')
          .bindMenu(this.CardMenu(item), { systemMaterial: IMMERSIVE_MENU_MATERIAL });
        }
      }
      .width('100%');
    }
    .width('100%')
    .padding(this.contentWidth < 320 ? 10 : 12)
    .backgroundColor(this.cardBackground())
    .borderRadius(16)
    .shadow({ radius: 0 })
    .border({ width: 1.5, color: this.selected.includes(this.itemRenderKey(item)) ? '#C86B8C' : Color.Transparent })
    .scale({ x: this.selected.includes(this.itemRenderKey(item)) ? 0.96 : 1,
      y: this.selected.includes(this.itemRenderKey(item)) ? 0.96 : 1 })
    .animation({ duration: 180, curve: Curve.EaseOut })
    .alignItems(HorizontalAlign.Start)
    .bindContextMenu(this.CardMenu(item), ResponseType.LongPress, { systemMaterial: IMMERSIVE_MENU_MATERIAL })
    .onClick(() => {
      if (this.editing) this.toggleSelection(item);
      else this.read(item);
    });
  }

  @Builder
  private DownloadedWaterfall(): void {
    WaterFlow({ scroller: this.flowScroller, footer: this.FileManagerButton }) {
      ForEach(this.projected(), (item: DownloadQueueItem) => {
        FlowItem() {
          this.DownloadedCard(item);
        }
        .width('100%')
        .transition(listItemTransition());
      }, (item: DownloadQueueItem) => this.itemRenderKey(item));
    }
    .width('100%')
    .height(LayoutPolicy.fixAtIdealSize)
    .columnsTemplate(this.contentWidth < 284 ? '1fr' : waterfallTemplate(this.contentWidth, this.largeCards))
    .columnsGap(WATERFALL_COLUMN_GAP)
    .rowsGap(WATERFALL_ROW_GAP)
    .enableScrollInteraction(false)
    .scrollBar(BarState.Off)
    .gesture(PinchGesture({ fingers: 2 })
      .onActionEnd((event: GestureEvent) => {
        this.onPinch(event, this.flowScroller);
      }));
  }

  @Builder
  private ActiveItemHeader(item: DownloadQueueItem): void {
    Button({ type: ButtonType.Normal }) {
      Row({ space: 16 }) {
        if (item.cover.length > 0) {
          Image(this.imageUrlForCover(item.cover))
            .width(64)
            .height(88)
            .borderRadius(10)
            .clip(true)
            .objectFit(ImageFit.Cover);
        } else {
          Column() {
            SymbolGlyph($r('sys.symbol.waveform_folder_fill'))
              .fontSize(24)
              .fontColor([$r('sys.color.font_secondary')]);
          }
          .width(64)
          .height(88)
          .justifyContent(FlexAlign.Center)
          .backgroundColor('rgba(128,128,136,0.16)')
          .borderRadius(10);
        }
        Column({ space: 8 }) {
          Text(item.title.length > 0 ? item.title : `${item.gid}`)
            .fontSize(16)
            .lineHeight(23)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('sys.color.font_primary'))
            .maxLines(3)
            .textOverflow({ overflow: TextOverflow.Ellipsis });
          Text(this.itemSiteAndQualityLive(item) + ' · ' + this.groupText(item))
            .maxLines(2)
            .textOverflow({ overflow: TextOverflow.Ellipsis })
            .fontSize(13)
            .lineHeight(19)
            .fontColor($r('sys.color.font_secondary'));
          Text(this.itemStatusLabelLive(item))
            .fontSize(13)
            .fontWeight(FontWeight.Medium)
            .fontColor(this.itemStatusColorLive(item));
        }
        .layoutWeight(1)
        .alignItems(HorizontalAlign.Start);
        if (this.editing) {
          Text(this.selected.includes(this.itemRenderKey(item)) ? '已选' : '未选')
            .fontSize(14).fontColor($r('sys.color.font_primary')).transition(feedbackTransition());
        } else if (item.token !== 'offline') {
          SymbolGlyph($r('sys.symbol.chevron_right'))
            .fontSize(14)
            .fontColor([$r('sys.color.font_secondary')]);
        }
      }
      .width('100%')
      .alignItems(VerticalAlign.Top);
    }
    .width('100%')
    .constraintSize({ minHeight: 88 })
    .padding(0)
    .backgroundColor(Color.Transparent)
    .stateEffect(this.editing || item.token !== 'offline')
    .hitTestBehavior(this.editing || item.token !== 'offline' ? HitTestMode.Default : HitTestMode.None)
    .borderRadius(10)
    .accessibilityText(`查看画廊 ${item.title.length > 0 ? item.title : item.gid}`)
    .onClick(() => {
      if (this.editing) this.toggleSelection(item);
      else if (item.token !== 'offline') this.onOpenItemDetail(this.latestItem(item));
    });
  }

  @Builder
  private PriorityButton(item: DownloadQueueItem): void {
    Button('优先下载', { type: ButtonType.Normal })
      .width(downloadCompact(this.contentWidth) ? '100%' : 100)
      .constraintSize({ minHeight: 48 })
      .fontSize(15)
      .fontColor($r('sys.color.font_primary'))
      .backgroundColor(this.controlBackground())
      .borderRadius(12)
      .shadow({ radius: 0 })
      .transition(feedbackTransition())
      .onClick(() => this.onLibraryAction('next', [this.itemRenderKey(item)], ''));
  }

  @Builder
  private ActiveItemCard(item: DownloadQueueItem): void {
    Column({ space: 18 }) {
      this.ActiveItemHeader(item);
      Column({ space: 12 }) {
        Row({ space: 12 }) {
          Text(this.itemProgressTextLive(item))
            .layoutWeight(1)
            .fontSize(13)
            .fontColor($r('sys.color.font_secondary'));
          Text(`${this.itemProgressPercentLive(item)}%`)
            .fontSize(15)
            .fontWeight(FontWeight.Medium)
            .fontColor($r('sys.color.font_primary'));
        }
        .width('100%');
        Progress({ value: this.itemProgressPercentLive(item), total: 100, type: ProgressType.Linear })
          .width('100%')
          .color('#C86B8C')
          .backgroundColor('rgba(128,128,136,0.16)')
          .style({ strokeWidth: 6 })
          .accessibilityText(`下载进度 ${this.itemProgressPercentLive(item)}%`);
        Flex({ wrap: FlexWrap.Wrap, justifyContent: FlexAlign.SpaceBetween }) {
          Text(`速度 ${this.itemSpeedTextLive(item)}`)
            .fontSize(13)
            .fontColor($r('sys.color.font_secondary'))
            .margin({ right: 16, bottom: 4 });
          Text(`剩余 ${this.itemRemainingTextLive(item)}`)
            .fontSize(13)
            .fontColor($r('sys.color.font_secondary'))
            .margin({ bottom: 4 });
        }
        .width('100%');
        if (this.itemActionTextLive(item).length > 0) {
          ForEach([this.itemActionKindLive(item)], (_kind: string) => {
            Text(this.itemActionTextLive(item))
              .width('100%')
              .fontSize(13)
              .fontColor(this.itemActionColorLive(item))
              .copyOption(CopyOptions.LocalDevice)
              .transition(feedbackTransition());
          }, (kind: string) => kind);
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Start);
      Row({ space: 12 }) {
        this.TextActionButton(
          (): Resource => this.shouldPauseItem(item) ? $r('sys.symbol.pause_fill') : $r('sys.symbol.play_fill'),
          (): string => this.itemCommandLabel(item),
          (): boolean => !this.shouldPauseItem(item),
          () => {
            if (this.shouldPauseItem(item)) {
              this.onPauseItem(this.latestItem(item));
            } else {
              this.onStartItem(this.latestItem(item));
            }
          },
          (): boolean => true,
          true
        );
        if (!downloadCompact(this.contentWidth) && !this.isItemRunning(this.latestItem(item)) && item.token !== 'offline') {
          this.PriorityButton(item);
        }
        Button('移除')
          .constraintSize({ minWidth: 80, minHeight: 48 })
          .padding({ left: 16, right: 16, top: 12, bottom: 12 })
          .fontSize(15)
          .fontColor($r('sys.color.ohos_id_color_warning'))
          .backgroundColor(this.controlBackground())
          .shadow({ radius: 0 })
          .borderRadius(12)
          .accessibilityText(`选择移除方式 ${item.title}`)
          .onClick(() => {
            this.onRemoveItem(this.latestItem(item));
          });
      }
      .visibility(this.editing ? Visibility.None : Visibility.Visible)
      .width('100%');
      if (!this.editing && downloadCompact(this.contentWidth) &&
        !this.isItemRunning(this.latestItem(item)) && item.token !== 'offline') {
        this.PriorityButton(item);
      }
    }
    .width('100%')
    .padding(downloadCardPadding(this.contentWidth))
    .alignItems(HorizontalAlign.Start)
    .borderRadius(20)
    .backgroundColor(this.cardBackground())
    .shadow({ radius: 0 });
  }

  @Builder
  private EmptyStateContent(title: string, downloaded: boolean): void {
    Column({ space: 12 }) {
      SymbolGlyph($r('sys.symbol.waveform_folder_fill'))
        .fontSize(40)
        .fontColor([$r('sys.color.font_secondary')]);
      Text(title)
        .fontSize(18)
        .fontWeight(FontWeight.Medium)
        .fontColor($r('sys.color.font_primary'));
      if (!downloaded && this.downloadedItems().length > 0) {
        Button('查看已下载')
          .constraintSize({ minHeight: 48 })
          .fontSize(15)
          .fontColor($r('sys.color.font_primary'))
          .backgroundColor(this.controlBackground())
          .shadow({ radius: 0 })
          .onClick(() => {
            this.onViewModeChange(DOWNLOAD_VIEW_DOWNLOADED);
          });
      }
    }
    .width('100%')
    .constraintSize({ minHeight: 168 })
    .padding(20)
    .justifyContent(FlexAlign.Center)
    .borderRadius(20)
    .backgroundColor(this.cardBackground())
    .shadow({ radius: 0 });
  }

  @Builder
  private ActiveEmptyState(): void {
    this.EmptyStateContent('暂无下载任务', false);
  }

  @Builder
  private FileManagerButton(): void {
    Row() {
      Button('在文件管理中查看', { type: ButtonType.Capsule })
        .constraintSize({ minHeight: 48 })
        .padding({ left: 24, right: 24 })
        .fontSize(15)
        .fontColor($r('sys.color.font_primary'))
        .backgroundColor(this.controlBackground())
        .shadow({ radius: 0 })
        .onClick(() => {
          this.onOpenDownloadDirectory();
        });
    }
    .width('100%')
    .padding({ top: 24, bottom: 8 })
    .justifyContent(FlexAlign.Center);
  }

  @Builder
  private DownloadedPage(): void {
    Scroll(this.downloadedScroller) {
      Column({ space: DOWNLOAD_SECTION_GAP }) {
        if (this.activeLoading) {
          SystemLoadingBlock({ message: '正在加载下载历史…', minHeight: 180 });
        } else if (this.downloadedItems().length === 0) {
          this.EmptyStateContent('暂无已下载画廊', true);
          this.FileManagerButton();
        } else {
          this.LibraryBar();
          if (this.projected().length > 0) {
            this.DownloadedWaterfall();
          } else {
            this.EmptyStateContent('没有匹配的书籍', true);
          }
        }
      }
      .width('100%')
      .alignItems(HorizontalAlign.Center);
    }
    .width(this.contentWidth)
    .height('100%')
    .align(Alignment.Top)
    .contentStartOffset(this.contentTopInset)
    .contentEndOffset(this.contentBottomInset + DOWNLOAD_BOTTOM_GAP)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring)
    .clip(true);
  }

  @Builder
  private ActivePage(): void {
    List({ space: DOWNLOAD_SECTION_GAP, scroller: this.activeScroller }) {
      if (this.activeLoading) {
        ListItem() {
          SystemLoadingBlock({ message: '正在加载下载任务…', minHeight: 180 });
        }
        .height(undefined)
        .transition(feedbackTransition());
      } else {
        if (this.activeItems().length > 0) {
          ListItem() {
            this.LibraryBar();
          }
          .height(undefined);
          ListItem() {
            this.TotalProgressBlock();
          }
          .width('100%')
          .height(undefined)
          .borderRadius(20);
          if (this.projected().length === 0) {
            ListItem() {
              Text('没有匹配的任务')
                .width('100%').padding(20).fontSize(14).fontColor($r('sys.color.font_secondary'))
                .borderRadius(20)
                .backgroundColor(this.cardBackground())
                .shadow({ radius: 0 });
            }
            .height(undefined)
            .transition(feedbackTransition());
          }
          ForEach(this.projected(), (item: DownloadQueueItem) => {
            ListItem() {
              this.ActiveItemCard(item);
            }
            .width('100%')
            .height(undefined)
            .borderRadius(20)
            .transition(listItemTransition());
          }, (item: DownloadQueueItem) => this.itemRenderKey(item));
        } else {
          ListItem() {
            this.ActiveEmptyState();
          }
          .height(undefined)
          .transition(feedbackTransition());
        }
        if (this.downloadRootText.length > 0) {
          ListItem() {
            Column({ space: 10 }) {
              Text('保存位置')
                .fontSize(17)
                .fontWeight(FontWeight.Medium)
                .fontColor($r('sys.color.font_primary'));
              Text(this.downloadRootText)
                .width('100%')
                .fontSize(14)
                .lineHeight(21)
                .fontColor($r('sys.color.font_secondary'))
                .copyOption(CopyOptions.LocalDevice);
            }
            .width('100%')
            .padding(downloadCardPadding(this.contentWidth))
            .alignItems(HorizontalAlign.Start)
            .borderRadius(20)
            .backgroundColor(this.cardBackground())
            .shadow({ radius: 0 });
          }
          .width('100%')
          .height(undefined)
          .borderRadius(20);
        }
      }
    }
    .width(this.contentWidth)
    .height('100%')
    .contentStartOffset(this.contentTopInset)
    .contentEndOffset(this.contentBottomInset + DOWNLOAD_BOTTOM_GAP)
    .scrollBar(BarState.Off)
    .edgeEffect(EdgeEffect.Spring, { alwaysEnabled: true })
    .clip(true);
  }

  build() {
    if (this.viewMode === DOWNLOAD_VIEW_ACTIVE) {
      this.ActivePage();
    } else {
      this.DownloadedPage();
    }
  }
}
