import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Exercise the production page selection, Swiper data source, loading jobs and
// maintenance logic with controlled preview, file and network boundaries.
function read(path) {
  return readFileSync(new URL('../entry/src/main/ets/' + path, import.meta.url), 'utf8');
}
const index = read('pages/Index.ets');
const view = read('pages/reader/ReaderPage.ets');
const loader = read('reader/ReaderPreloader.ets').replace(/^import .*$/gm, '').replace(/^export /gm, '');
const source = view.slice(view.indexOf('export class ReaderPageDataSource'), view.indexOf('const EMPTY_READER_VIRTUAL_PAGE'))
  .replace('export class', 'class');
function methods(text, names) {
  return names.map(name => {
    const start = text.search(new RegExp('\\n  (?:private )?(?:async )?' + name + '\\('));
    assert.notEqual(start, -1, 'missing method ' + name);
    return text.slice(start, text.indexOf('\n  }', start) + 4);
  }).join('\n');
}

const indexMethods = [
  'openNativeReaderByPageUrl', 'returnFromNativeReader', 'normalizeReaderReturnViewMode',
  'loadNativeAllPreviewPages', 'requestNativeAllPreviewPages',
  'rebuildReaderPageDataSource', 'readerPageIndexForSwiperIndex', 'readerSwiperIndexForPageIndex',
  'isReaderReverseSwiperOrder', 'isReaderVerticalDirection', 'readerTotalPageCount', 'syncReaderSwiperIndex',
  'readerPreviewPageSizeEstimate', 'cacheReaderPreviewPage', 'loadReaderPreviewPageIntoCache',
  'resolveReaderPageUrlByIndex', 'localReaderPageUrl', 'mergeNativePreviewItems', 'readerPreviewForAbsolutePosition',
  'ensureReaderPagePrepared', 'fetchAndCacheReaderPage', 'ensureReaderImageCached', 'readerSelectedImageUrl',
  'loadReaderPageImage', 'resolveReaderVirtualPage', 'handleReaderVirtualPageImageReady',
  'handleReaderVirtualPageImageError', 'handleReaderSwiperChange', 'activateReaderPageIndex',
  'showReaderPageByOffset', 'jumpNativeReader', 'canShiftNativeReaderBackward', 'canShiftNativeReaderForward',
  'hasActiveReaderPage', 'cancelReaderPrefetchWindow', 'scheduleReaderPreloadWindow', 'readerAutoPartnerPage',
  'refreshCacheMemoryAfterCleanup', 'runCachePolicyCleanup', 'emptyCacheCleanupResult', 'cacheFilesSize'
];
const pageSource = view.slice(view.indexOf('struct ReaderImagePage {'));
const viewMethods = [
  'aboutToAppear', 'aboutToDisappear', 'pageKey', 'onSelectionChanged', 'startLoad', 'loadPage', 'setProgress',
  'acceptImageEvent', 'markImageReady', 'stopProgressTicker', 'stopRenderRetryTimer', 'retryOrFail',
  'readerFinalErrorMessage'
];
const harness = stripTypeScriptTypes(`(() => {
  ${loader}
  ${source}
  ${view.slice(view.indexOf('function readerErrorMessage'), view.indexOf('@Component'))}
  ${view.split('\n').filter(line => /^const READER_IMAGE_RENDER_/.test(line)).join('\n')}
  return {
    Reader: class {
      resetMangaPage() {}
      queueMangaTranslation() {}
      readerPageDataSource = new ReaderPageDataSource();
      readerPreloader = new ReaderPreloader(i => this.loadReaderPageImage(i), 2);
      ${methods(index, indexMethods)}
    },
    Slot: class {
      ${methods(pageSource, viewMethods)}
    }
  };
})()`);

const tick = () => new Promise(resolve => setImmediate(resolve));
const url = index => 'page/' + index;
const preview = i => ({ position: i, pageUrl: url(i), pageLabel: String(i + 1) });
const page = i => ({ ...preview(i), pageIndex: i, imageUrl: 'small/' + i, originImageUrl: 'large/' + i });
const batch = i => ({ items: Array.from({ length: 20 }, (_, j) => preview(i * 20 + j)), pageIndex: i, pageCount: 3 });
function fixture({ start = 19, direction = '0', getBatch = batch, delayImage } = {}) {
  const calls = { previews: [], html: [], files: [], reloads: 0, timers: [], fineClears: 0 };
  const files = new Map();
  const { Reader, Slot } = vm.runInNewContext(harness, {
    clearFinePages: () => { calls.fineClears++; },
    ROUTE_NATIVE_READER: 'reader', ROUTE_NATIVE_DETAIL: 'detail', READER_PRELOAD_SIDE_COUNT: 5, CACHE_CATEGORY_READER: 'reader', CACHE_CATEGORY_GALLERY: 'gallery',
    CACHE_CATEGORY_IMAGE_SEARCH: 'search', clampNumber: (n, min, max) => Math.max(min, Math.min(n, max)),
    setTimeout(fn) { calls.timers.push(fn); return calls.timers.length; }, clearTimeout() {},
    fileIo: { accessSync: path => files.has(path) },
    NativeEhClient: {
      async fetchGalleryPreviewPage(site, detailUrl, i) {
        calls.previews.push(i);
        return getBatch(i);
      },
      async fetchReaderPage(site, pageUrl) {
        calls.html.push(pageUrl);
        return page(Number(pageUrl.split('/')[1]));
      }
    }
  });
  const reader = Object.assign(new Reader(), {
    nativeViewMode: 'reader', readerDirection: direction, nativeReaderPage: page(start),
    readerLayout: { dual: false, continuous: false },
    nativeDetail: { gid: 5, detailUrl: 'fixture', pages: 60, previewPageCount: 3 },
    nativePreviewItems: batch(0).items, nativeAllPreviewItems: [], nativePreviewPageIndex: 0,
    nativePreviewPageCount: 3, nativeAllPreviewPageCount: 0, nativeAllPreviewLoadedPages: 0,
    readerPageSourceGeneration: 0, readerCacheEpoch: 0, readerLoadedPreviewPages: new Set(),
    readerPageCache: new Map(), readerImageCache: new Map(), readerImageInFlight: new Map(),
    readerPageInFlight: new Map(), readerPageRetrySkipKeys: new Map(), readerPreviewPageInFlight: new Map(),
    cacheMaxSizeMb: 10, cacheRetentionDays: 1, galleryImageCache: new Map(), galleryImageInFlight: new Map(),
    imageSearchPath: '', readerMenuVisible: true, readerSettingsVisible: true, readerAutoTransferring: true,
    createLocalReaderPageIfAvailable() {}, readerExistingCachedImageUri: () => '',
    readerImageCacheKey: p => reader.readerSelectedImageUrl(p), readerImageCachePath: (_, key) => key,
    showReaderTopInfo() {}, readableErrorMessage: e => e.message, toast: assert.fail,
    async downloadReaderImageToCache(p, key) {
      calls.files.push(key);
      if (delayImage) await delayImage(key);
      files.set(key, { path: key, size: 10, modifiedAt: Date.now() });
      reader.readerImageCache.set(key, { localUri: key, localPath: key, pageIndex: p.pageIndex });
      return key;
    },
    abilityFilesDir: () => '/files', collectManagedCacheFiles: () => Array.from(files.values()),
    removeCacheFile: file => files.delete(file.path), removeEmptyManagedCacheDirectories() {},
    formatCacheSize: n => String(n)
  });
  reader.rebuildReaderPageDataSource(true);
  reader.readerPageDataSource.registerDataChangeListener({ onDataReloaded() { calls.reloads++; } });
  function slot(i) {
    return Object.assign(new Slot(), {
      page: reader.readerPageDataSource.getData(reader.readerSwiperIndexForPageIndex(i)),
      loadGeneration: 0, activeKey: '', imageUrl: '', loading: true, imageReady: false, error: '',
      progressTimerId: -1, renderRetryTimerId: -1, zoom: { setFit() {} }, startProgressTicker() {},
      onResolvePage: item => reader.resolveReaderVirtualPage(item),
      onPageImageReady: (item, key) => reader.handleReaderVirtualPageImageReady(item, key)
    });
  }
  return { reader, files, calls, slot };
}

for (const direction of ['0', '1', '2']) {
  test('ready page survives a preview boundary, selection, and backtracking in direction ' + direction, async () => {
    const { reader, slot, calls } = fixture({ direction });
    const next = slot(20);
    next.aboutToAppear();
    await tick();
    assert.equal(next.imageUrl, 'small/20');
    next.markImageReady();
    const generation = next.loadGeneration;
    reader.handleReaderSwiperChange(direction === '1' ? 39 : 20);
    next.selected = true;
    next.onSelectionChanged();
    reader.showReaderPageByOffset(-1);
    reader.showReaderPageByOffset(1);
    reader.rebuildReaderPageDataSource();
    await tick();
    assert.equal(next.imageReady, true);
    assert.equal(next.loadGeneration, generation);
    assert.equal(reader.readerDisplayImageUrl, 'small/20');
    assert.equal(reader.readerSwiperIndex, direction === '1' ? 39 : 20);
    assert.equal(reader.nativeReaderPage.pageIndex, 20);
    assert.ok(reader.readerMenuVisible && reader.readerSettingsVisible && reader.readerAutoTransferring);
    assert.deepEqual(calls.previews, [1]);
    assert.equal(calls.files.filter(key => key === 'small/20').length, 1);
    assert.equal(calls.html.filter(key => key === url(20)).length, 1);
    assert.equal(calls.timers.length, 0, 'no deferred data source reset');
  });
}

test('jump rejects invalid or unchanged input without silently clamping or reloading', async () => {
  const { reader } = fixture({ start: 1 });
  const feedback = [];
  reader.toast = message => feedback.push(message);
  reader.readerLayout = { continuous: false };
  reader.readerSeekSignal = 0;
  for (const value of ['', '0', '61', '1.5', '-1', '2e1', '2']) {
    reader.readerJumpInput = value;
    await reader.jumpNativeReader();
    assert.equal(reader.nativeReaderPage.pageIndex, 1);
    assert.equal(reader.readerSeekSignal, 0);
  }
  assert.equal(feedback.length, 7);
  assert.match(feedback[0], /1 至 60/);
  assert.match(feedback.at(-1), /第 2 页/);
  reader.readerJumpInput = ' 23 ';
  await reader.jumpNativeReader();
  assert.equal(reader.nativeReaderPage.pageIndex, 22);
  assert.equal(reader.readerJumpInput, '');
  assert.equal(reader.readerSeekSignal, 1);
});

test('late preview completion cannot move a reader back after a jump or start off-window HTML', async () => {
  const pending = Promise.withResolvers();
  const { reader, calls } = fixture({ getBatch: i => i === 1 ? pending.promise : batch(i) });
  reader.activateReaderPageIndex(20);
  assert.equal(reader.hasActiveReaderPage(), true);
  assert.equal(reader.nativeReaderPage.pageIndex, 20);
  reader.readerJumpInput = '60';
  await reader.jumpNativeReader();
  pending.resolve(batch(1));
  await tick();
  assert.equal(reader.readerSwiperIndex, 59);
  assert.equal(reader.nativeReaderPage.pageIndex, 59);
  assert.equal(reader.canShiftNativeReaderForward(), false);
  assert.ok(!calls.html.includes(url(20)));
  assert.deepEqual(calls.previews, [1, 2]);
  reader.activateReaderPageIndex(0);
  assert.equal(reader.canShiftNativeReaderBackward(), false);
});

test('late preview completion after route exit has no effect on the next gallery', async () => {
  const pending = Promise.withResolvers();
  const { reader, calls } = fixture({ getBatch: () => pending.promise });
  assert.equal(calls.fineClears, 1, 'a source reload clears the old fine page cache');
  reader.cancelReaderPrefetchWindow();
  assert.equal(calls.fineClears, 2, 'leaving clears the warmed pages');
  reader.nativeViewMode = 'detail';
  reader.nativeDetail.detailUrl = 'other';
  pending.resolve(batch(1));
  await tick();
  assert.equal(reader.nativeAllPreviewItems.length, 0);
  assert.equal(calls.files.length, 0);
  assert.equal(reader.readerPreloader.ready(20), undefined);
});

test('cleanup preserves the active window and a pending transfer with or without evictions', async () => {
  const pending = Promise.withResolvers();
  const { reader, files, calls } = fixture({ delayImage: key => key === 'small/20' && pending.promise });
  await tick();
  reader.activateReaderPageIndex(18);
  const generation = reader.readerPageSourceGeneration;
  const transfer = reader.readerImageInFlight.get('small/20');
  assert.ok(transfer);
  reader.runCachePolicyCleanup(false);
  files.get('small/18').modifiedAt = 0;
  files.set('expired', { path: 'expired', size: 100, modifiedAt: 0 });
  reader.readerImageCache.set('expired', { localPath: 'expired', localUri: 'expired', pageIndex: 100 });
  reader.cacheMaxSizeMb = 0;
  reader.runCachePolicyCleanup(false);
  assert.ok(files.has('small/18'));
  assert.ok(!files.has('expired'));
  assert.equal(reader.readerImageCache.has('expired'), false);
  assert.equal(reader.readerPageSourceGeneration, generation);
  assert.equal(reader.readerImageInFlight.get('small/20'), transfer);
  assert.ok(reader.readerPageCache.has(url(20)));
  assert.equal(reader.readerDisplayImageUrl, 'small/18');
  pending.resolve();
  await tick();
  assert.equal(calls.files.filter(k => k === 'small/20').length, 1);
  assert.equal(calls.timers.length, 0);
});

test('a mode switch isolates old image, error and retry events for the same index', async () => {
  const pending = Promise.withResolvers();
  const { reader, slot } = fixture({ delayImage: key => key === 'small/19' && pending.promise });
  const old = slot(19);
  await tick();
  reader.readerUseOriginImage = true;
  reader.rebuildReaderPageDataSource(true);
  const current = slot(19);
  current.aboutToAppear();
  await tick();
  current.markImageReady();
  pending.resolve();
  await tick();
  reader.handleReaderVirtualPageImageError(old.page, 'large/19');
  reader.handleReaderVirtualPageImageReady(old.page, 'small/19');
  await assert.rejects(reader.resolveReaderVirtualPage(old.page), /失效/);
  assert.equal(reader.readerPreloader.ready(19).displayUrl, 'large/19');
  assert.equal(reader.readerDisplayImageUrl, 'large/19');
  assert.equal(current.acceptImageEvent('large/19', current.loadGeneration), false);
});

test('a detached pending slot rejoins its preload and ignores stale image events', async () => {
  const pending = Promise.withResolvers();
  const { slot, calls } = fixture({ delayImage: key => key === 'small/19' && pending.promise });
  const current = slot(19);
  current.aboutToAppear();
  await tick();
  const first = current.loadGeneration;
  current.aboutToDisappear();
  current.aboutToAppear();
  pending.resolve();
  await tick();
  assert.equal(current.acceptImageEvent('small/19', first), false);
  assert.equal(current.acceptImageEvent('small/19', current.loadGeneration), true);
  current.markImageReady();
  current.aboutToDisappear();
  current.aboutToAppear();
  assert.equal(current.imageReady, true);
  assert.equal(calls.files.filter(k => k === 'small/19').length, 1);
});

test('selecting a failed neighbor resubscribes to a recovered preload', async () => {
  const { reader, slot } = fixture();
  const next = slot(20);
  await tick();
  next.loading = false;
  next.error = '加载失败';
  next.activeKey = next.pageKey();
  reader.activateReaderPageIndex(20);
  next.selected = true;
  next.onSelectionChanged();
  await tick();
  assert.equal(next.imageUrl, 'small/20');
  assert.equal(next.error, '');
});

test('reading pauses a thumbnail sweep and returning resumes at its contiguous cursor', async () => {
  const { reader, calls } = fixture({ start: 0 });
  await tick();
  const snapshots = [];
  const summary = { gid: 5 };
  const routes = [];
  Object.assign(reader, {
    nativeViewMode: 'previews', nativeAllPreviewComplete: false, nativeAllPreviewLoading: true,
    nativeAllPreviewLoadSerial: 4, nativeAllPreviewLoadedPages: 1, nativeAllPreviewPageCount: 3,
    nativeAllPreviewItems: batch(0).items, readerReturnViewMode: 'previews',
    createSummaryFromDetail: () => summary, saveNativeRouteSnapshot: () => snapshots.push(reader.nativeAllPreviewItems.length),
    pushNativeRoute: (...args) => routes.push(args), ensureNativeSiteReady: () => true,
    persistCurrentReaderProgress() {}, stopReaderRuntimeState() { this.cancelReaderPrefetchWindow(); },
    clearReaderTransitionSnapshot() {}, prefetchGalleryPreviewImages() {}
  });
  await reader.openNativeReaderByPageUrl(url(5));
  assert.equal(reader.nativeAllPreviewLoadSerial, 5);
  assert.equal(reader.nativeAllPreviewLoading, false);
  assert.deepEqual(snapshots, [20]);
  assert.deepEqual(routes, [[summary, 'reader', url(5)]]);
  reader.nativeViewMode = 'reader';
  await reader.cacheReaderPreviewPage(2);
  assert.equal(reader.nativeAllPreviewLoadedPages, 1, 'a random jump must not skip missing previews');
  assert.equal(reader.nativeAllPreviewItems.length, 40);
  reader.returnFromNativeReader();
  assert.equal(reader.nativeViewMode, 'previews');
  assert.equal(reader.nativeAllPreviewLoading, true);
  assert.equal(reader.nativeAllPreviewItems.length, 40);
  calls.timers.shift()();
  await tick();
  assert.equal(reader.nativeAllPreviewComplete, true);
  assert.equal(reader.nativeAllPreviewItems.length, 60);
  assert.deepEqual(calls.previews.slice(0, 2), [2, 1]);
});
