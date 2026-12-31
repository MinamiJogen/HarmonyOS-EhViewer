import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../entry/src/main/ets/' + name + '.ets', import.meta.url), 'utf8');
const source = code => stripTypeScriptTypes(code.replace(/^import [^;]+;/gm, '').replace(/^export /gm, ''));
const index = read('pages/Index');
const config = read('constants/AppConstants')
  .match(/^export const (?:CATEGORY_NON_H|CATEGORY_ALL|SHOWCASE_MODE_KEY): .*;$/gm).join('\n');
const policy = vm.runInNewContext(source(config + '\n' + read('privacy/ShowcaseMode') +
  '\n({isNonHCategory, showcaseListUrl, showcaseWebPageAllowed, SHOWCASE_MODE_KEY})'));

function page(methods, globals = {}) {
  const body = ['isShowcaseGallery', ...methods].map(name => {
    const at = index.search(new RegExp('\\n  private (?:async )?' + name + '\\('));
    assert.ok(at > 0, name);
    return index.slice(at, index.indexOf('\n  }', at) + 4);
  }).join('\n');
  const instance = vm.runInNewContext(source('new class { ' + body + ' }'), {
    ...policy, NAV_HOME: 0, NAV_SEARCH: 1, NAV_LIBRARY: 2, LIBRARY_FAVORITES: 0, SHOWCASE_HIDDEN_MESSAGE: 'hidden',
    ...globals
  });
  return Object.assign(instance, { showcaseMode: true, showcaseReclassified: [] });
}

const rows = ['Non-H', 'Manga', '', '256', '本地'].map((categoryLabel, index) => ({
  categoryLabel, gid: index + 1, title: 'Non-H', site: 'e', token: 'abcde01234',
  detailUrl: 'https://e-hentai.org/g/' + (index + 1) + '/abcde01234/', thumb: 'cover' + index
}));
const ids = list => Array.from(list, item => item.gid);

test('only the exact Non-H category and its Android bit are accepted', () => {
  for (const label of ['Non-H', ' NON-h ', '256']) assert.equal(policy.isNonHCategory(label), true);
  for (const label of ['', undefined, null, 'Non-H Manga', 'H', '本地', '1023', '257', 'Other']) {
    assert.equal(policy.isNonHCategory(label), false);
  }
});

test('search URLs override exclusions, preserving pagination and the original search when disabled', () => {
  for (const path of ['', 'watched', 'tag/artist%3Aabc', 'uploader/one']) {
    const base = 'https://exhentai.org/' + path;
    const url = base + '?f_cats=4&f_search=a%26b&next=66&f_cats=999#anchor';
    const expected = base + '?f_search=a%26b&next=66&f_cats=767#anchor';
    assert.equal(policy.showcaseListUrl(url, true), expected);
    assert.equal(policy.showcaseListUrl(expected, true), expected);
    assert.equal(policy.showcaseListUrl(url, false), url);
  }
  assert.equal(policy.showcaseListUrl('https://e-hentai.org/', true), 'https://e-hentai.org/?f_cats=767');
  for (const path of ['favorites.php?favcat=3', 'popular', 'toplist.php?tl=1', 'g/123/abcde01234/']) {
    const url = 'https://e-hentai.org/' + path;
    assert.equal(policy.showcaseListUrl(url, true), url);
    assert.equal(policy.showcaseWebPageAllowed(url), false);
  }
  assert.equal(policy.showcaseWebPageAllowed('https://forums.e-hentai.org/index.php?act=Login'), true);
  assert.equal(policy.showcaseWebPageAllowed('https://exhentai.org/uconfig.php'), true);
  assert.equal(policy.showcaseWebPageAllowed('https://forums.e-hentai.org/index.php?showtopic=1'), false);
});

test('showcase defaults off, restores the saved mode at startup and preserves it on a failed refresh', () => {
  const constants = read('constants/AppConstants')
    .match(/^export const (?:APP_LOCK_\w+|BACKGROUND_PREVIEW_PROTECTION|SHOWCASE_MODE)_KEY: .*;$/gm);
  const storage = new Map();
  const privacy = vm.runInNewContext(source(constants.join('\n') + '\n' + read('privacy/PrivacySettings') +
    '\n({ initializePrivacyAppStorageDefaults, syncPrivacySettingsToAppStorage, readPrivacySettings })'), {
    AppStorage: { setOrCreate: (key, value) => storage.set(key, value) }
  });
  privacy.initializePrivacyAppStorageDefaults();
  assert.equal(storage.get('showcase_mode'), false);
  const prefs = new Map([['showcase_mode', true]]);
  const store = { getSync: (key, fallback) => prefs.get(key) ?? fallback };
  assert.equal(privacy.syncPrivacySettingsToAppStorage(store).showcaseMode, true);
  assert.equal(storage.get('showcase_mode'), true);
  assert.equal(storage.get('app_lock_enabled'), false);
  assert.equal(storage.get('background_preview_protection_enabled'), true);
  const failed = { getSync() { throw new Error('unavailable'); } };
  assert.equal(privacy.readPrivacySettings(failed, false, true, true).showcaseMode, true);
  prefs.set('showcase_mode', false);
  assert.equal(privacy.syncPrivacySettingsToAppStorage(store).showcaseMode, false);
  assert.equal(storage.get('showcase_mode'), false);
});

test('showcase hides unrelated fine jobs, totals and replies without changing the worker queue', () => {
  const queue = read('reader/translation/FineQueueView');
  const methods = queue.slice(queue.indexOf('  private service('), queue.indexOf('  @Builder'));
  const job = (id, state, categoryLabel) => ({ id, state, record: { categoryLabel, pages: 10 }, completed: 4 });
  const jobs = [job('shelf', 'done', 'Non-H'), job('hidden', 'done', 'Manga'),
    job('unknown', 'active', ''), job('active', 'active', 'Non-H')];
  const view = vm.runInNewContext(source('new class { ' + methods + ' }'), {
    fineJobs: { list: () => jobs.slice() },
    fineLettering: () => false, FINE_SERVICE_NAME: 'test', IMMERSIVE_DIALOG_MATERIAL: {},
    ...policy
  });
  view.showcaseReclassified = [];
  assert.match(queue, /@StorageProp\(SHOWCASE_MODE_KEY\) @Watch\('showcaseChanged'\)/);
  const dialogs = [];
  view.getUIContext = () => ({ showAlertDialog: dialog => dialogs.push(dialog) });
  view.confirm(jobs[1], '移除', '', () => assert.fail('stale prompt removed a hidden job'));
  view.showReplies(jobs[1]);
  assert.equal(view.replyVisible, true);
  view.showcaseMode = true;
  view.showcaseChanged();
  assert.equal(view.replyVisible, false);
  assert.equal(view.replyJobId, '');
  view.showReplies(jobs[1]);
  assert.equal(view.replyVisible, false);
  dialogs[0].buttons[1].action();
  view.confirm(jobs[1], '移除', '', () => {});
  assert.equal(dialogs.length, 1);
  assert.deepEqual(view.rows(1, false), [jobs[0]]);
  assert.deepEqual(view.rows(1, true), [jobs[3]]);
  assert.equal(view.totalLabel(), '1 个任务 · 共 10 页\n已翻译 4 页 · 已嵌字 0 页');
  view.showReplies(jobs[0]);
  assert.equal(view.replyVisible, true);
  view.showcaseMode = false;
  view.showcaseChanged();
  assert.equal(view.replyVisible, true);
  assert.deepEqual(view.rows(1, false), jobs.slice(0, 2));
  assert.deepEqual(view.rows(1, true), jobs.slice(2));
});

const galleryMethods = ['showcaseModeChanged', 'refreshShowcaseGalleries', 'refreshVisibleGalleryListsFromRaw',
  'visibleTopListEntries', 'applyLocalGalleryFilters', 'shouldHideGalleryByLocalFilters', 'filterHiddenCount',
  'applySearchGalleryList', 'appendSearchGalleryList', 'appendGalleryItems', 'gallerySummaryKey', 'workspaceItems',
  'visibleHistoryItems', 'visibleBookmarks', 'setShowcaseMode', 'clearHistory', 'prefetchGalleryImages'];
const scopeNames = Array.from(index.matchAll(/private (\w+)RawResults: NativeGallerySummary\[\]/g), m => m[1]);
assert.deepEqual(scopeNames.sort(), ['favorite', 'home', 'search', 'topListGallery']);
function galleries(runtime = {}) {
  const instance = Object.assign(page(galleryMethods, { downloadRuntime: runtime }), {
    activeSection: 2, libraryPanel: 1, historyItems: rows.slice(), workspaceLibrary: rows.slice(),
    localFavorites: [rows[0]], topListEntryRawResults: [...rows, { gid: 0, url: '/uploader/example', thumb: '' }],
    imageSearchPath: '/before.jpg', imageSearchSerial: 4, addressInput: rows[1].detailUrl,
    fullScreenWebUrl: rows[1].detailUrl, nativeDetail: { gid: 0 }, signInSyncSerial: 0,
    excludedLanguageTags: [], activeGalleryFilters: () => [], galleryMatchesExcludedLanguage: () => false
  });
  for (const scope of scopeNames) instance[scope + 'RawResults'] = rows.slice();
  return instance;
}

test('toggling re-filters every retained list and split rail, preserves user filters and restores the originals', () => {
  const instance = galleries();
  instance.showcaseModeChanged();
  for (const scope of scopeNames) {
    assert.deepEqual(ids(instance[scope + 'Results']), [1, 4]);
    assert.deepEqual(ids(instance[scope + 'RawResults']), [1, 2, 3, 4, 5]);
  }
  assert.deepEqual(ids(instance.workspaceItems()), [1, 4]);
  assert.deepEqual(ids(instance.topListEntryResults), [1, 4, 0]);
  assert.equal(instance.fullScreenWebUrl, '');
  assert.equal(instance.imageSearchPath, '');
  instance.activeGalleryFilters = () => ['rule'];
  instance.galleryMatchesFilter = item => item.gid === 1;
  instance.refreshVisibleGalleryListsFromRaw();
  assert.deepEqual(ids(instance.homeResults), [4]);
  instance.showcaseMode = false;
  instance.showcaseModeChanged();
  assert.deepEqual(ids(instance.homeResults), [2, 3, 4, 5]);
  assert.deepEqual(ids(instance.workspaceItems()), [1, 2, 3, 4, 5]);
  assert.deepEqual(ids(instance.topListEntryResults), [1, 2, 3, 4, 5, 0]);
});

test('late responses, image results and appended pages use the current mode before rendering or prefetching', () => {
  const instance = galleries();
  const requests = [];
  instance.ensureGalleryImageCached = async url => requests.push(url);
  instance.applySearchGalleryList({ items: rows.slice(0, 3), requestUrl: 'image' });
  instance.appendSearchGalleryList({ items: rows.slice(2), requestUrl: 'next', resultCount: '5' });
  instance.prefetchGalleryImages(rows, 'image');
  assert.deepEqual(ids(instance.searchResults), [1, 4]);
  assert.deepEqual(requests, ['cover0', 'cover3']);
  instance.showcaseMode = false;
  instance.showcaseModeChanged();
  assert.deepEqual(ids(instance.searchResults), [1, 2, 3, 4, 5]);
});

test('only visible history can be cleared and unclassified bookmarks need an exact local match', () => {
  const instance = galleries();
  instance.bookmarks = rows.map(item => ({ title: item.title, url: item.detailUrl }));
  instance.bookmarks.push({ title: 'Non-H', url: rows[0].detailUrl + 'other' });
  instance.bookmarks[3].categoryLabel = '256';
  instance.bookmarks[1].categoryLabel = 'Manga';
  instance.localDao = { deleteHistoryItems: async items => assert.deepEqual(ids(items), [1, 4]) };
  let saved;
  instance.writeValue = (_, value) => { saved = JSON.parse(value); };
  assert.deepEqual(ids(instance.visibleHistoryItems()), [1, 4]);
  assert.deepEqual(Array.from(instance.visibleBookmarks(), entry => entry.url), [rows[0].detailUrl, rows[3].detailUrl]);
  instance.clearHistory();
  assert.deepEqual(ids(saved), [2, 3, 5]);
  instance.showcaseMode = false;
  assert.deepEqual(ids(instance.visibleHistoryItems()), [2, 3, 5]);
  assert.equal(instance.visibleBookmarks().length, 6);
});

test('the switch requires a successful write and temporarily masks running notifications', () => {
  const runtime = { backgroundRunning: true, privateNotice: false };
  const instance = galleries(runtime);
  let saved = false;
  const syncs = [];
  Object.assign(instance, { showcaseMode: false, privateDownloadNotice: false, privacySettingsRevision: 0,
    writeValue: (name, value) => { assert.equal(name, 'showcase_mode'); return saved; },
    queueDownloadRuntimeStateSync: force => syncs.push(force) });
  instance.setShowcaseMode(true);
  assert.equal(instance.showcaseMode, false);
  assert.equal(instance.privacySettingsRevision, 1);
  assert.deepEqual(syncs, []);
  saved = true;
  instance.setShowcaseMode(true);
  assert.equal(instance.showcaseMode, true);
  assert.equal(runtime.privateNotice, true);
  instance.setShowcaseMode(false);
  assert.equal(runtime.privateNotice, false);
  assert.deepEqual(syncs, [true, true]);
});

test('the visible shelf, task totals and displayed CSV do not filter the underlying worker snapshot', () => {
  const runtime = { itemsInitialized: true, itemsSnapshot: rows.map(row => ({
    ...row, status: row.gid > 2 ? 'done' : 'running'
  })) };
  const instance = Object.assign(page(['downloadItemsSource', 'downloadedTaskCount', 'activeDownloadTaskCount',
    'exportDownloadCsv', 'setDownloadCsvText', 'readerDownloadedImageUri'], {
    downloadRuntime: runtime, DOWNLOAD_STATUS_DONE: 'done', DOWNLOAD_STATUS_DELETED: 'deleted', DOWNLOAD_INFO_HEADER: 'gid'
  }), {
    downloadKey: gid => String(gid), isDownloadKeyRemoved: () => false, downloadDisplayItem: item => item,
    cloneDownloadItem: item => ({ ...item }), downloadCsvLine: item => String(item.gid), toast() {},
    downloadImportExportText: 'old draft', nativeDetail: rows[0], findDownloadItem: () => rows[1]
  });
  assert.deepEqual(ids(instance.downloadItemsSource(true)), [1, 4]);
  assert.deepEqual(ids(instance.downloadItemsSource()), [1, 2, 3, 4, 5]);
  assert.equal(instance.activeDownloadTaskCount(), 1);
  assert.equal(instance.downloadedTaskCount(), 1);
  assert.equal(instance.readerDownloadedImageUri(0), '');
  instance.exportDownloadCsv();
  assert.equal(instance.showcaseDownloadCsv, 'gid\n1\n4');
  assert.equal(instance.downloadImportExportText, 'old draft');
  instance.showcaseMode = false;
  assert.equal(instance.downloadedTaskCount(), 3);
  assert.deepEqual(ids(instance.downloadItemsSource(true)), [1, 2, 3, 4, 5]);
});

function routes(client) {
  const snapshots = new Map();
  const events = [];
  const instance = page(['openNativeDetail', 'loadNativeRoute', 'loadNativeDetail', 'restoreNativeRouteSnapshot',
    'nativeRouteSnapshotKey', 'showNativeDetailPreview', 'shouldReplaceNativeDetailPreview', 'createDetailPreviewFromSummary',
    'rejectGalleryDetail', 'dismissHiddenGallery', 'clearPushedNativeRouteState', 'loadOfflineReader', 'loadNativeReaderByPageUrl',
    'pushNativeRoute', 'createRecordFromDetail'], {
    NativeEhClient: client, sharedNativeRouteSnapshots: snapshots, ROUTE_NATIVE_DETAIL: 'detail', ROUTE_NATIVE_READER: 'reader',
    ROUTE_NATIVE_PREVIEWS: 'previews', ROUTE_NATIVE_COMMENTS: 'comments', createEmptyNativeGalleryDetail: () => ({gid:0})
  });
  Object.assign(instance, {
    siteMode: 'e', activeSection: 1, nativeViewMode: 'list', nativeDetail: { gid: 0 }, nativeDetailRevision: 0,
    nativeAllPreviewLoadSerial: 0, workspaceRequest: 0, detailRequest: 0, nativeError: '', ensureNativeSiteReady: () => true,
    saveCurrentGalleryListScrollOffset() {}, hideSearchSuggestionOverlay() {}, stopReaderRuntimeState() {},
    clearTagSearchReturnDetail() {}, refreshHandoff() {}, resetNativeDetailAccountPanels() {},
    runGalleryCoverTransition: action => action(), scrollNativeSubPageToTop() {}, saveNativeRouteSnapshot() {},
    toast: text => events.push(text), prefetchGalleryDetailCover: () => events.push('cover'),
    loadNativePreviewPage: async () => events.push('preview'), recordHistory: item => events.push(item.title)
  });
  return { instance, events, snapshots };
}

test('a shared or parent link has no preview or history before a verified Non-H detail', async () => {
  for (const label of ['Non-H', 'Manga', '']) {
    const request = Promise.withResolvers();
    const { instance, events } = routes({ fetchGalleryDetail: () => request.promise });
    const item = { ...rows[0], categoryLabel: '', title: 'unverified' };
    const pending = instance.openNativeDetail(item);
    assert.equal(instance.nativeDetail.gid, 0);
    assert.deepEqual(events, []);
    request.resolve({ ...item, title: 'resolved', categoryLabel: label, pages: 10 });
    await pending;
    assert.deepEqual(events, label === 'Non-H' ? ['cover', 'preview', 'resolved'] : ['hidden']);
    assert.equal(instance.nativeViewMode, label === 'Non-H' ? 'detail' : 'list');
  }
});

test('a conflicting detail rejects a stale summary, cached reader snapshots and offline routes', async () => {
  const { instance, events, snapshots } = routes({ fetchGalleryDetail: async item => ({...item, categoryLabel:'Other'}) });
  snapshots.set(instance.nativeRouteSnapshotKey('e', rows[0]), {detail: rows[1]});
  await instance.openNativeDetail(rows[0]);
  assert.equal(instance.nativeDetail.gid, 0);
  assert.deepEqual(events, ['hidden']);
  assert.equal(snapshots.size, 0);
  assert.equal(instance.isShowcaseGallery(rows[0]), false);
  instance.pushNativeRoute(rows[0], 'reader');
  await instance.loadOfflineReader(rows[2], 1);
  assert.deepEqual(events, ['hidden', 'hidden', 'hidden']);
  assert.equal(instance.nativeViewMode, 'list');
});
