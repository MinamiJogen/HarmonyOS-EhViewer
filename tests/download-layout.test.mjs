import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Exercise the layout policy and controller routing. The source checks below
// cover ArkUI wiring; presentation, gesture timing and blur still need a device.
const read = name => readFileSync(new URL('../entry/src/main/ets/' + name + '.ets', import.meta.url), 'utf8');
const index = read('pages/Index');
const view = read('download/DownloadQueueView');
const layout = read('download/DownloadLayout').replace(/^export /gm, '');
const app = read('constants/AppConstants');
const method = (src, name) => {
  const start = src.indexOf('  private ' + name + '(');
  assert.ok(start >= 0, name);
  return src.slice(start, src.indexOf('\n  }', start) + 4);
};
const constants = [...app.split('\n'), ...index.split('\n')]
  .filter(line => /^(?:export )?const (?:HDS_MINI_TITLE_BAR_HEIGHT|PAGE_BOTTOM_SPACING|FLOATING_BOTTOM_TAB_BAR_HEIGHT|DOWNLOAD_TITLE_BAR_BOTTOM_HEIGHT|SEARCH_TITLE_BAR_BOTTOM_HEIGHT)\b/.test(line))
  .join('\n').replace(/^export /gm, '');
const api = vm.runInNewContext(stripTypeScriptTypes([
  constants, layout, 'class Page {',
  ...['pageContentStartOffset', 'pageContentEndOffset', 'activeNavigationScrollers', 'setDownloadViewMode',
    'syncDownloadSelection', 'effectiveDownloadViewMode', 'reconcileDownloadViewMode'].map(name => method(index, name)),
  '}', '({Page, downloadBodyWidth, downloadCardPadding, downloadCompact, DOWNLOAD_TABS_HEIGHT, DOWNLOAD_TOP_GAP,',
  'DOWNLOAD_BOTTOM_GAP, DOWNLOAD_SECTION_GAP, DOWNLOAD_TOOLBAR_ROW, DOWNLOAD_TOOLBAR_GAP, downloadToolbarHeight,',
  'DOWNLOAD_MENU_DIAMETER, DOWNLOAD_MENU_TARGET, DOWNLOAD_MENU_OFFSET, HDS_MINI_TITLE_BAR_HEIGHT, PAGE_BOTTOM_SPACING})'
].join('\n')), { NAV_LIBRARY: 'library', NAV_SEARCH: 'search', MY_PAGE_DOWNLOADS: 'downloads',
  DOWNLOAD_VIEW_ACTIVE: 'active', DOWNLOAD_VIEW_DOWNLOADED: 'downloaded', MY_PAGE_MAIN: 'main' });

test('native tab changes also switch the HDS scroller and progress ticks do not reset the selection animation', () => {
  assert.match(index, /@Watch\('syncDownloadSelection'\) private downloadViewSelectedIndexes/);
  assert.match(method(index, 'DownloadTitleBarSegmentContent'), /enableStateAnimation: true/);
  const page = Object.assign(new api.Page(), {
    libraryScroller: {}, downloadTaskScroller: {}, activeSection: 'library', myPage: 'downloads',
    hasVisibleNativeSubPage: () => false, downloadViewMode: 'downloaded', downloadViewSelectedIndexes: [0]
  });
  for (const selected of [1, 0, 1, 0]) {
    const linked = [selected];
    page.downloadViewSelectedIndexes = linked;
    page.syncDownloadSelection();
    assert.equal(page.effectiveDownloadViewMode(), selected ? 'active' : 'downloaded');
    assert.equal(page.activeNavigationScrollers()[0], selected ? page.downloadTaskScroller : page.libraryScroller);
    page.reconcileDownloadViewMode();
    assert.equal(page.downloadViewSelectedIndexes, linked);
  }
  page.setDownloadViewMode('active');
  assert.equal(page.downloadViewSelectedIndexes[0], 1);
});

test('download content clears the full title at rest and scrolls behind its immersive gradient', () => {
  const section = method(index, 'LibrarySection');
  const downloads = section.slice(section.lastIndexOf('} else {'));
  assert.match(downloads, /QueuePager\(\{\s*active: this\.effectiveDownloadViewMode\(\) === DOWNLOAD_VIEW_ACTIVE/);
  assert.match(downloads, /shelf: .*this\.DownloadQueueSection\(DOWNLOAD_VIEW_DOWNLOADED\)/);
  assert.match(downloads, /tasks: .*this\.DownloadQueueSection\(DOWNLOAD_VIEW_ACTIVE\)/);
  assert.doesNotMatch(downloads, /Scroll\(|\.padding\(|\.clip\(|\.backgroundColor\(|PageContentStartSpacer/);
  const queue = method(index, 'DownloadQueueSection');
  assert.match(queue, /contentTopInset: this\.pageContentStartOffset\(\) \+ DOWNLOAD_TOP_GAP/);
  assert.match(queue, /contentBottomInset: this\.pageContentEndOffset\(\)/);
  assert.match(index, /this\.DownloadTitleBarSegment\(\);\s*},\s*height: DOWNLOAD_TABS_HEIGHT/);
  assert.match(method(index, 'DownloadTitleBarSegment'), /surfaceHeight: DOWNLOAD_TABS_HEIGHT/);
  assert.match(method(index, 'DownloadTitleBarSegmentContent'), /\.height\(DOWNLOAD_TABS_HEIGHT\)/);
  assert.ok(api.DOWNLOAD_TABS_HEIGHT >= 44 + 6 + 8);
  assert.ok(api.DOWNLOAD_TOP_GAP >= 8);
  for (const top of [0, 24, 49, 72]) {
    const page = new api.Page();
    Object.assign(page, { systemSafeTop: top, systemSafeBottom: 28,
      shouldShowDownloadTitleSegment: () => true, shouldShowTopListTitleSegment: () => false,
      shouldShowSearchTitleBarInput: () => false, currentTitleBarHeight: () => api.HDS_MINI_TITLE_BAR_HEIGHT,
      shouldShowBottomTabs: () => false });
    assert.equal(page.pageContentStartOffset(), top + api.HDS_MINI_TITLE_BAR_HEIGHT + api.DOWNLOAD_TABS_HEIGHT);
    assert.equal(page.pageContentEndOffset(), 28 + api.PAGE_BOTTOM_SPACING);
  }
});

test('HDS binds the current tab scroller; loading, empty, populated and filtered states keep the same viewport', () => {
  const page = new api.Page();
  Object.assign(page, { libraryScroller: {}, downloadTaskScroller: {}, activeSection: 'library', myPage: 'downloads',
    hasVisibleNativeSubPage: () => false, effectiveDownloadViewMode: () => page.tab });
  for (const tab of ['downloaded', 'active', 'downloaded', 'active']) {
    page.tab = tab;
    assert.equal(page.activeNavigationScrollers()[0], tab === 'active' ? page.downloadTaskScroller : page.libraryScroller);
  }
  const section = method(index, 'DownloadQueueSection');
  assert.match(section, /activeScroller: this\.downloadTaskScroller/);
  assert.match(section, /downloadedScroller: this\.libraryScroller/);
  assert.match(section, /viewMode: mode,\s*isCurrent: mode === this\.effectiveDownloadViewMode\(\)/);
  assert.doesNotMatch(view, /ContentTransition\(|activeContent(?:Start|End)Offset|DownloadedEmptyPage/);
  const shelf = method(view, 'DownloadedPage');
  const queue = method(view, 'ActivePage');
  assert.match(shelf, /Scroll\(this\.downloadedScroller\)/);
  assert.match(queue, /List\(\{ space: DOWNLOAD_SECTION_GAP, scroller: this\.activeScroller/);
  assert.match(shelf, /Column\(\{ space: DOWNLOAD_SECTION_GAP \}\)/);
  assert.ok(api.DOWNLOAD_SECTION_GAP >= 12 && api.DOWNLOAD_SECTION_GAP <= 16);
  for (const content of [shelf, queue]) {
    assert.match(content, /if \(this\.activeLoading\)/);
    assert.match(content, /\.contentStartOffset\(this\.contentTopInset\)/);
    assert.match(content, /\.contentEndOffset\(this\.contentBottomInset \+ DOWNLOAD_BOTTOM_GAP\)/);
    assert.match(content, /\.clip\(true\)/);
  }
  assert.match(method(view, 'FileManagerButton'), /\.padding\(\{ top: 24, bottom: 8 \}\)/);
  assert.ok(api.DOWNLOAD_BOTTOM_GAP >= 16);
});

test('download title uses HDS adaptive light and the same fade length as the inset', () => {
  const page = vm.runInNewContext(stripTypeScriptTypes(`
    ${layout}
    new class {
      isPrimaryTitlePage() { return false; }
      shouldShowDownloadTitleSegment() { return this.download; }
      titleBarIconSurfaceStyle() { return {}; }
      ${method(index, 'titleBarStyleOptions')}
    }()
  `), {
    HdsScrollEffectType: { IMMERSIVE_GRADIENT_BLUR: 'immersive', GRADIENT_BLUR: 'normal' },
    TITLE_BAR_DIVIDER_COLOR: '', TITLE_BAR_GRADIENT_BLUR_RADIUS: 20, BlurStrategy: { ENABLE: true },
    hdsMaterial: { MaterialType: { ADAPTIVE: 'adaptive' }, MaterialLevel: { ADAPTIVE: 'adaptive' } },
    $r: name => name
  });
  page.download = true;
  const style = page.titleBarStyleOptions();
  assert.equal(style.scrollEffectOpts.scrollEffectType, 'immersive');
  assert.equal(style.systemMaterialEffect.materialType, 'adaptive');
  assert.equal(style.scrollEffectStyle.backgroundStyle.maskExtraHeight, api.DOWNLOAD_TOP_GAP);
  assert.equal(style.originalStyle.backgroundStyle.maskExtraHeight, api.DOWNLOAD_TOP_GAP);
  page.download = false;
  assert.equal(page.titleBarStyleOptions().scrollEffectOpts.scrollEffectType, 'normal');
});

test('the tabs, shelf and queue use identical gutters; narrow screens reflow controls instead of shrinking the search box', () => {
  for (const width of [280, 320, 336, 344, 360, 375, 380, 390, 411, 412, 440, 600, 709, 744, 840, 1280, 1920]) {
    const body = api.downloadBodyWidth(width);
    const inner = body - 2 * api.downloadCardPadding(body);
    assert.ok(body <= 920 && width - body >= 24);
    const compact = api.downloadCompact(body);
    const search = body - 2 * (body < 320 ? 12 : 16) - (compact ? 0 : api.DOWNLOAD_TOOLBAR_ROW + 62 + 20);
    assert.ok(search >= 210, 'search on ' + width);
    const primary = inner - 80 - 12 - (compact ? 0 : 100 + 12);
    assert.ok(primary >= 108, 'primary action on ' + width);
  }
  assert.match(method(index, 'DownloadTitleBarSegmentContent'), /\.width\(downloadBodyWidth\(this\.pageViewportWidth\)\)/);
  for (const page of ['DownloadedPage', 'ActivePage']) {
    assert.match(method(view, page), /\.width\(this\.contentWidth\)\s*\.height\('100%'\)/);
  }
  assert.match(method(index, 'DownloadQueueSection'), /contentWidth: downloadBodyWidth\(this\.pageViewportWidth\)/);
  assert.match(method(view, 'SelectionTools'), /wrap: FlexWrap\.Wrap/);
  assert.match(method(view, 'DownloadedCard'), /wrap: FlexWrap\.Wrap/);
  assert.equal((method(view, 'LibraryToolbar').match(/this\.LibraryControls\(\)/g) || []).length, 2);
  assert.match(method(view, 'PriorityButton'), /downloadCompact\(this\.contentWidth\) \? '100%' : 100/);
  assert.match(method(view, 'DownloadedWaterfall'), /this\.contentWidth < 284 \? '1fr'/);
});

test('only the active queue wraps its controls and summary, the shelf stays one row at every width', () => {
  const summary = method(view, 'TaskSummary');
  const toolbar = method(view, 'LibraryToolbar');
  const bar = method(view, 'LibraryBar');
  assert.doesNotMatch(summary + toolbar + bar, /DOWNLOAD_SHELF_SORTS|最近添加/);
  assert.match(method(view, 'FilterContent'), /排列顺序[\s\S]*?DOWNLOAD_SHELF_SORTS/);
  assert.match(toolbar, /this\.viewMode === DOWNLOAD_VIEW_ACTIVE && !downloadCompact\(this\.contentWidth\)\) \{\s*this\.LibraryControls/);
  assert.match(toolbar, /this\.viewMode === DOWNLOAD_VIEW_ACTIVE && downloadCompact\(this\.contentWidth\)\) \{\s*Row[^;]+this\.TaskSummary\(\);\s*this\.LibraryControls/);
  assert.match(bar, /this\.viewMode === DOWNLOAD_VIEW_ACTIVE && !downloadCompact\(this\.contentWidth\)\) \{\s*Row[^;]+this\.TaskSummary/);
  assert.match(toolbar, /this\.viewMode === DOWNLOAD_VIEW_DOWNLOADED && this\.filtersActive\(\)\) \{\s*this\.Pill\('清空筛选'.*this\.clearFilters\(\)/);
  const lines = [...summary.matchAll(/\.lineHeight\((\d+)\)/g)].map(match => Number(match[1]));
  const lineGap = Number(summary.match(/Column\(\{ space: (\d+)/)[1]);
  assert.equal(lines.length, 2);
  assert.ok(lines[0] + lineGap + lines[1] <= api.DOWNLOAD_TOOLBAR_ROW);
  assert.match(summary, /Text\('清空筛选'\)[\s\S]*?this\.clearFilters\(\)/);
  assert.match(summary, /TextOverflow\.Ellipsis/);
  assert.match(toolbar, /Column\(\{ space: DOWNLOAD_TOOLBAR_GAP \}\)/);
  assert.equal((toolbar.match(/\.height\(DOWNLOAD_TOOLBAR_ROW\)/g) || []).length, 3);
  assert.ok(api.DOWNLOAD_TOOLBAR_ROW >= 44);
  assert.equal(api.DOWNLOAD_TOOLBAR_GAP, 8);
  for (const viewport of [336, 360, 380, 411, 412, 709, 744, 1280]) {
    const width = api.downloadBodyWidth(viewport);
    const compact = viewport < 412;
    assert.equal(api.downloadCompact(width), compact);
    const rows = compact ? 2 : 1;
    const used = rows * api.DOWNLOAD_TOOLBAR_ROW + (rows - 1) * api.DOWNLOAD_TOOLBAR_GAP;
    assert.equal(api.downloadToolbarHeight(width, true) - used, 8, 'queue outline space at ' + viewport);
    assert.equal(api.downloadToolbarHeight(width, false), api.DOWNLOAD_TOOLBAR_ROW + 8, 'single shelf row at ' + viewport);
  }
});

test('compact card menu has three small dots, full touch target and matching long-press menu', () => {
  const card = method(view, 'DownloadedCard');
  assert.equal(card.match(/Circle\(\)\.width\(3\)\.height\(3\)/g)?.length, 3);
  assert.match(card, /\.width\(DOWNLOAD_MENU_DIAMETER\)\.height\(DOWNLOAD_MENU_DIAMETER\)/);
  assert.match(card, /\.responseRegion\(\{ x: DOWNLOAD_MENU_OFFSET, y: DOWNLOAD_MENU_OFFSET,\s+width: DOWNLOAD_MENU_TARGET, height: DOWNLOAD_MENU_TARGET/);
  assert.match(card, /\.bindMenu\(this\.CardMenu\(item\), \{ systemMaterial: IMMERSIVE_MENU_MATERIAL/);
  assert.match(card, /\.bindContextMenu\(this\.CardMenu\(item\), ResponseType\.LongPress/);
  const menu = method(view, 'CardMenu');
  assert.match(menu, /MenuItem\(\{ content: this\.fineMenuLabel\(item\) \}\)\s*\.onClick\(\(\) => this\.onFine\(this\.latestItem\(item\), this\.projected\(\)\.map\(bookKey\)\)\)/);
  assert.ok(menu.indexOf('this.fineMenuLabel(item)') < menu.indexOf("if (item.token !== 'offline')"));
  assert.match(card, /\.accessibilityText\('书籍操作'\)/);
  assert.ok(api.DOWNLOAD_MENU_DIAMETER <= 30);
  assert.ok(api.DOWNLOAD_MENU_TARGET >= 44);
  assert.equal(api.DOWNLOAD_MENU_DIAMETER - 2 * api.DOWNLOAD_MENU_OFFSET, api.DOWNLOAD_MENU_TARGET);
  assert.ok(-api.DOWNLOAD_MENU_OFFSET <= 10, 'hit target remains inside the smallest card padding');
});

test('empty and filtered views retain useful states, file access and destructive action explanations', () => {
  assert.doesNotMatch(view, /点按选择|试试其他关键词|添加下载后，可在这里|画廊会显示在这里/);
  assert.match(method(view, 'DownloadedPage'), /暂无已下载画廊[\s\S]*?this\.FileManagerButton\(\)/);
  assert.match(method(view, 'ActiveEmptyState'), /暂无下载任务/);
  assert.match(method(view, 'ActivePage'), /没有匹配的任务/);
  assert.match(method(view, 'DownloadedPage'), /没有匹配的书籍/);
  assert.match(method(view, 'EmptyStateContent'), /查看已下载[\s\S]*?onViewModeChange\(DOWNLOAD_VIEW_DOWNLOADED\)/);
  assert.match(method(view, 'GroupContent'), /删除分组后，组内作品移回默认分组，文件会保留/);
  assert.match(method(view, 'OrderContent'), /暂停的任务不会自动开始/);
});

test('return from fullscreen observes a delayed status bar and removes only the page listener on exit', async () => {
  const asyncStart = index.indexOf('  private async applyReaderWindowState(');
  assert.ok(asyncStart > 0);
  const apply = index.slice(asyncStart, index.indexOf('\n  }', asyncStart) + 4);
  const listener = index.match(/private readonly onSafeAreaChange = [\s\S]*?\n  };/)?.[0];
  assert.ok(listener);
  const observed = new Set();
  let top = 0;
  const host = {
    on(name, fn) { assert.equal(name, 'avoidAreaChange'); observed.add(fn); },
    off(name, fn) { assert.equal(name, 'avoidAreaChange'); assert.ok(observed.delete(fn)); },
    getWindowAvoidArea(type) { return { topRect: {height:top}, bottomRect: {height:type === 1 ? 84 : 0} }; },
    async setWindowKeepScreenOn() {}, async setPreferredOrientation() {}, async setWindowLayoutFullScreen() {},
    async setWindowSystemBarEnable(bars) { assert.ok(bars.includes('status')); },
    async setWindowSystemBarProperties() {}
  };
  const page = vm.runInNewContext(stripTypeScriptTypes(`
    new class {
      updatePopupPageVisible = true;
      obtainReaderWindow() { return host; }
      getUIContext() { return {px2vp: n => n / 3}; }
      ${listener}
      ${['readWindowInsets', 'stopWatchingWindowInsets', 'watchWindowInsets'].map(n => method(index,n)).join('\n')}
      ${apply}
    }()`), { host, window: { Orientation: {UNSPECIFIED:0}, AvoidAreaType: {TYPE_SYSTEM:0,TYPE_NAVIGATION_INDICATOR:1} },
      BOTTOM_NAV_SAFE_FALLBACK:0 });
  await page.applyReaderWindowState(false);
  await page.applyReaderWindowState(false);
  assert.equal(observed.size, 1);
  assert.equal(page.systemSafeTop, 0);
  top = 117;
  for (const change of observed) change({type:0});
  assert.equal(page.systemSafeTop, 39);
  assert.equal(page.systemSafeBottom, 28);
  page.stopWatchingWindowInsets();
  assert.equal(observed.size, 0);
  page.updatePopupPageVisible = false;
  await page.applyReaderWindowState(false);
  assert.equal(observed.size, 0);
});
