import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Run the page methods themselves. A deferred request lets each test choose
// which gallery or search owns the page when that request finishes.
const page = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
const noop = () => {};
function harness(methods, globals = {}) {
  const code = methods.map(name => {
    const start = page.search(new RegExp('\\n  private (?:async )?' + name + '\\('));
    assert.ok(start > 0, 'missing page method ' + name);
    return page.slice(start, page.indexOf('\n  }', start) + 4);
  }).join('\n');
  return vm.runInNewContext(stripTypeScriptTypes('new class {' + code + '}()'), {
    NAV_SEARCH: 1, SEARCH_HISTORY_MAX_COUNT: 100, WATERFALL_BATCH_PAGE_COUNT: 3, GallerySite: { EX: 'ex' }, ...globals
  });
}

test('private searches still execute without overwriting the normal draft, suggestions or persisted history', async () => {
  const index = harness(['setNativeQuery', 'addSearchHistoryQuery', 'saveSearchHistoryQueries', 'searchNative',
    'recordHistory', 'persistCurrentReaderProgress']);
  const prefs = new Map(), writes = [], requests = [];
  Object.assign(index, {
    privateBrowsing: false, searchHistoryQueries: ['earlier'], writeValue: (key, value) => prefs.set(key, value),
    localDao: { replaceSearchHistoryQueries: async items => writes.push([...items]) },
    updateSearchSuggestions: noop, updateSearchHistorySuggestions: noop, hideSearchSuggestionOverlay: noop,
    clearTagSearchReturnDetail: noop, clearMyNavigationPath: noop, buildAdvancedSearchUrl: () => index.nativeQuery,
    loadSearchGalleryList: async url => requests.push(url)
  });
  index.setNativeQuery('public');
  await index.searchNative();
  index.privateBrowsing = true;
  index.setNativeQuery('private');
  await index.searchNative();
  index.recordHistory({ gid: 99 });
  index.persistCurrentReaderProgress();
  assert.deepEqual(requests, ['public', 'private']);
  assert.equal(prefs.get('native_query'), 'public');
  assert.deepEqual(JSON.parse(prefs.get('search_history_queries')), ['public', 'earlier']);
  assert.deepEqual([...index.searchHistoryQueries], ['public', 'earlier']);
  assert.deepEqual(writes, [['public', 'earlier']]);
});

const list = id => ({ items: [id], requestUrl: id });
function search(client) {
  const index = harness(['openUtility', 'runImageSearch', 'imageSearchCurrent', 'invalidateSearchRequests',
    'loadGalleryListBatch', 'loadSearchGalleryList', 'loadMoreSearchGalleryList', 'prepareSearchImage'],
    { NativeEhClient: client, searchJpeg: client.searchJpeg });
  return Object.assign(index, {
    siteMode: 'e', imageSearchPath: 'selected.jpg', imageSearchLoading: false, searchListLoadSerial: 0,
    imageSearchSerial: 0, nativeAllPreviewLoadSerial: 0, detailRequest: 0, utilityVisible: true, utilityPage: 'image',
    searchNextUrl: 'next', searchListUrl: 'first', applied: [], ensureNativeSiteReady: () => true,
    reloadLocalGalleryFilters: async () => {}, nextWaterfallBatchUrl: () => '', fetchGalleryListForUrl: client.text,
    applySearchGalleryList: result => index.applied.push(result.requestUrl),
    appendSearchGalleryList: result => index.applied.push(result.requestUrl), prefetchGalleryImages: noop,
    clearTagSearchReturnDetail: noop, clearMyNavigationPath: noop, abilityFilesDir: () => '/fake',
    scheduleCacheMaintenance: noop, removed: [], removePathRecursive: path => index.removed.push(path)
  });
}

for (const method of ['loadSearchGalleryList', 'loadMoreSearchGalleryList']) {
  test('image search supersedes a pending ' + method + ' batch', async () => {
    const slow = Promise.withResolvers(), started = Promise.withResolvers();
    const index = search({ text: () => { started.resolve(); return slow.promise; },
      searchByImage: async () => list('image') });
    const prior = index[method]('text');
    await started.promise;
    await index.runImageSearch();
    assert.equal(index.searchLoading, false);
    slow.resolve(list('stale'));
    await prior;
    assert.deepEqual(index.applied, ['image']);
    assert.equal(index.searchResultsActive, true);
  });
}

test('a later text query or route change invalidates a pending image response', async () => {
  for (const outcome of ['success', 'failure', 'route']) {
    const slow = Promise.withResolvers(), started = Promise.withResolvers();
    const index = search({ text: async () => list('text'),
      searchByImage: () => { started.resolve(); return slow.promise; } });
    const prior = index.runImageSearch();
    await started.promise;
    if (outcome === 'route') index.invalidateSearchRequests();
    else await index.loadSearchGalleryList('text');
    if (outcome === 'failure') slow.reject(Error('old failure'));
    else slow.resolve(list('old image'));
    await prior;
    assert.deepEqual(index.applied, outcome === 'route' ? [] : ['text']);
    assert.equal(index.imageSearchLoading, false);
    assert.equal(index.imageSearchError, '');
  }
});

test('reopening a sheet during filter preparation does not upload the old selection', async () => {
  const ready = Promise.withResolvers();
  let uploads = 0;
  const index = search({ searchByImage: async () => { uploads++; return list('old image'); } });
  index.reloadLocalGalleryFilters = () => ready.promise;
  const prior = index.runImageSearch();
  index.utilityVisible = false;
  index.openUtility('image');
  ready.resolve();
  await prior;
  assert.equal(uploads, 0);
  assert.equal(index.utilityVisible, true);
  assert.equal(index.imageSearchLoading, false);
});

test('a stale image conversion cannot replace a new selection or stop its loading indicator', async () => {
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const index = search({ searchJpeg: uri => uri === 'A' ? first.promise : second.promise });
  const old = index.prepareSearchImage('A');
  index.openUtility('image');
  const fresh = index.prepareSearchImage('B');
  first.resolve();
  await old;
  assert.equal(index.imageSearchPath, '');
  assert.equal(index.imageSearchLoading, true);
  second.resolve();
  await fresh;
  assert.equal(index.removed.length, 1);
  assert.notEqual(index.imageSearchPath, index.removed[0]);
  assert.equal(index.imageSearchLoading, false);
});

const detail = gid => ({ gid, detailUrl: 'gallery-' + gid, comments: [] });
function gallery(client) {
  const index = harness(['detailRequestCurrent', 'loadNativeAllComments', 'voteGalleryComment',
    'changeNativePreviewPage', 'loadNativePreviewPage'], { NativeEhClient: client });
  return Object.assign(index, {
    nativeDetail: detail(11), siteMode: 'e', nativeDetailRevision: 0, detailRequest: 0,
    commentsRequest: 0, previewRequest: 0, readerCacheEpoch: 0, snapshots: [], notices: [],
    ensureNativeSiteReady: () => true, ensureDetailAccountCredential: () => true, hiddenNativeCommentCount: () => 0,
    createSummaryFromDetail: () => index.nativeDetail, saveNativeRouteSnapshot: item => index.snapshots.push(item.gid),
    rebuildReaderPageDataSource: noop, prefetchGalleryPreviewImages: noop, toast: msg => index.notices.push(msg),
    applyVoteCommentResult: () => { index.voted = true; }
  });
}

test('late comments and votes cannot replace the current gallery or its snapshot', async () => {
  for (const change of ['url', 'site', 'request', 'detach']) {
    const pending = Promise.withResolvers();
    const index = gallery({ fetchGalleryDetailComments: () => pending.promise, voteComment: () => pending.promise });
    const old = index.loadNativeAllComments();
    const vote = index.voteGalleryComment({ id: 1 }, 1);
    if (change === 'url') index.nativeDetail = detail(22);
    if (change === 'site') index.siteMode = 'ex';
    if (change === 'request') index.detailRequest++;
    if (change === 'detach') index.downloadPageDetached = true;
    const expected = index.nativeDetail;
    pending.resolve(detail(11));
    await Promise.all([old, vote]);
    assert.equal(index.nativeDetail, expected);
    assert.equal(index.voted, undefined);
    assert.deepEqual(index.snapshots, []);
    assert.deepEqual(index.notices, []);
  }
});

test('comment reload ignores a stale error while allowing the current result to update the snapshot', async () => {
  const a = Promise.withResolvers(), b = Promise.withResolvers();
  const replies = [a.promise, b.promise];
  const index = gallery({ fetchGalleryDetailComments: () => replies.shift() });
  const old = index.loadNativeAllComments();
  const fresh = index.loadNativeAllComments();
  a.reject(Error('first'));
  await old;
  assert.equal(index.nativeCommentsLoading, true);
  assert.deepEqual(index.notices, []);
  b.resolve({ ...detail(11), comments: [{ id: 1 }] });
  await fresh;
  assert.equal(index.nativeCommentsLoading, false);
  assert.equal(index.nativeDetail.comments.length, 1);
  assert.deepEqual(index.snapshots, [11]);
});

test('preview failure or success from gallery A cannot clear the loading state or pages of B', async () => {
  for (const failed of [false, true]) {
    const a = Promise.withResolvers(), b = Promise.withResolvers();
    const index = gallery({ fetchGalleryPreviewPage: (_, url) => url === 'gallery-11' ? a.promise : b.promise });
    const old = index.changeNativePreviewPage(2);
    index.nativeDetail = detail(22);
    const fresh = index.changeNativePreviewPage(3);
    if (failed) a.reject(Error('first'));
    else a.resolve({ items: ['A'], pageIndex: 2, pageCount: 10 });
    await old;
    assert.equal(index.nativePreviewLoading, true);
    assert.equal(index.nativeError, '');
    assert.deepEqual(index.snapshots, []);
    b.resolve({ items: ['B'], pageIndex: 3, pageCount: 15 });
    await fresh;
    assert.equal(index.nativePreviewLoading, false);
    assert.deepEqual(index.nativePreviewItems, ['B']);
    assert.deepEqual(index.snapshots, [22]);
  }
});
