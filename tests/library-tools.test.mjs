import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = path => readFileSync(new URL('../entry/src/main/ets/' + path + '.ets', import.meta.url), 'utf8');
const run = (text, scope = {}) => vm.runInNewContext(stripTypeScriptTypes(text.replace(/^export /gm, '')), scope);
const page = read('pages/Index');
const native = read('ehviewer/EhNative');
function extract(source, start, end = '\n}') {
  const at = source.indexOf(start);
  assert.ok(at >= 0, 'Missing ' + start);
  const stop = source.indexOf(end, at);
  assert.ok(stop >= at);
  return source.slice(at, stop + end.length);
}
function harness(names, scope = {}) {
  const methods = names.map(name => {
    const line = page.split('\n').find(line => line.match(new RegExp('^  private (async )?' + name + '\\(')));
    assert.ok(line, name);
    return extract(page, line, '\n  }');
  });
  return run('new class { ' + methods.join('\n') + ' }()', scope);
}
const archive = run(read('library/ArchiveGuard') + '\n;({checkBookZip, naturalPageOrder})');
function zip(name, attrs = 0) {
  const bytes = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(bytes.length, 26);
  const entry = Buffer.alloc(46);
  entry.writeUInt32LE(0x02014b50);
  entry.writeUInt16LE(bytes.length, 28);
  entry.writeUInt16LE(attrs, 40);
  const footer = Buffer.alloc(22);
  footer.writeUInt32LE(0x06054b50);
  footer.writeUInt16LE(1, 8);
  footer.writeUInt16LE(1, 10);
  footer.writeUInt32LE(entry.length + bytes.length, 12);
  footer.writeUInt32LE(local.length + bytes.length, 16);
  return Buffer.concat([local, bytes, entry, bytes, footer]);
}
function validate(buffer) {
  return archive.checkBookZip(buffer.length, (start, len) => {
    assert.ok(start >= 0 && start + len <= buffer.length);
    return new DataView(buffer.buffer, buffer.byteOffset + start, len);
  });
}

test('CBZ understands Unicode directories and natural page order, disallows traversal and link entries', () => {
  validate(zip('第1卷/第10页.jpg'));
  assert.deepEqual(['第10页', '第2页', '第01页'].sort(archive.naturalPageOrder), ['第01页', '第2页', '第10页']);
  for (const name of ['../x', 'a/../../x', '/x', 'a\\x', 'a\0b', 'C:/foo', './x']) {
    assert.throws(() => validate(zip(name)), /不安全/);
  }
  assert.throws(() => validate(zip('test.jpg', 0xa1ff)), /不安全/);
});
test('CBZ rejects mismatched name fields, encryption, oversized images and truncated directories', () => {
  const file = zip('a/b.jpg');
  file[30] = 90;
  assert.throws(() => validate(file), /不安全/);
  const encrypted = zip('a.jpg');
  encrypted[35 + 8] = 1;
  assert.throws(() => validate(encrypted), /不安全/);
  const oversized = zip('a.jpg');
  oversized.writeUInt32LE(0xff000000, 35 + 24);
  assert.throws(() => validate(oversized), /不安全/);
  assert.throws(() => validate(file.subarray(0, -1)), /不安全/);
});
const onlyFns = (source, list) => list.map(name => extract(source, 'function ' + name + '(')).join('\n');
const galleryBase = { gid: 123, title: 'Book', site: 'e', token: 'abcdef0123', pages: 40, detailUrl: 'https://bad.test/g/' };
const library = run([
  read('utils/RecordUtils'), read('reader/ReaderLayout'),
  onlyFns(read('download/DownloadLibrary'), ['readBookTags', 'tagList']),
  onlyFns(read('storage/PreferenceParsers'), ['parseBookmarks', 'parseQuickSearches', 'parseLocalGalleryRecord']),
  read('library/LibraryBackup').replace(/^import .+;$/gm, ''),
  ';({LibraryBackup, parseLibraryBackup, androidRow, safeRecord})'
].join('\n'), {
  EhUrl: { galleryDetail: (site, gid, token) => 'https://e-hentai.org/g/' + gid + '/' + token + '/' },
  GallerySite: { E: 'e', EX: 'ex' }, CATEGORY_ALL: 1023, SEARCH_MODE_NORMAL: 'normal'
});
test('backup preview ignores arbitrary paths, URLs, account fields and malformed preference data', () => {
  const data = new library.LibraryBackup();
  data.favorites = [{ ...galleryBase, cover: 'file:///private/image', cookie: 'secret' }, { ...galleryBase, gid: -1 }];
  data.downloads = [{ ...galleryBase, downloadDir: '/etc', status: 'downloading' }];
  data.bookmarks = [{ url: 'javascript:alert(1)' }, { url: 'https://exhentai.org/g/1/abcdef0123/' }];
  data.groups = { 'e-123': '新书', '/x': 'no' };
  data.tags = [{ key: 'e-123', tags: ['长篇', '长篇'] }];
  data.progress = { 'ex-123': 30, 'e-123': -4, '__invalid': 1 };
  data.presets = [{name:'夜间',layout:{ tapMode:32, brightness:-40 }}];
  data.notes = { 'ex-123': [{ page: 10, text: 'memo', favorite: true, arbitrary: 9 }] };
  const safe = library.parseLibraryBackup(JSON.stringify(data));
  assert.equal(safe.favorites.length, 1);
  assert.equal(safe.favorites[0].detailUrl, 'https://e-hentai.org/g/123/abcdef0123/');
  assert.equal(safe.groups['e-123'], '新书');
  assert.equal(safe.tags[0].tags.join(','), '长篇');
  assert.equal(safe.bookmarks.length, 1);
  assert.deepEqual({ ...safe.progress }, { 'ex-123': 30 });
  assert.equal(safe.presets[0].layout.brightness, -40);
  assert.equal(safe.presets[0].layout.tapMode, 0);
  assert.equal(safe.notes['ex-123'][0].text, 'memo');
  assert.doesNotMatch(JSON.stringify(safe), /arbitrary|javascript|bad.test|etc|cookie|secret|private\/image|\/x/);
  assert.throws(() => library.parseLibraryBackup('{}'), /格式/);
  assert.throws(() => library.parseLibraryBackup('x'.repeat(8388609)), /8 MB/);
});
test('bookmark backups preserve gallery categories and leave older bookmarks unclassified', () => {
  const data = new library.LibraryBackup();
  data.bookmarks = [
    { url: 'https://exhentai.org/g/1/abcdef0123/', title: 'Old' },
    { url: 'https://e-hentai.org/g/2/abcdef0123/', categoryLabel: 'Non-H' },
    { url: 'https://e-hentai.org/g/3/abcdef0123/', categoryLabel: 256 },
    { url: 'https://e-hentai.org/g/4/abcdef0123/', categoryLabel: ['Non-H'] }
  ];
  const restored = library.parseLibraryBackup(JSON.stringify(data));
  assert.deepEqual(Array.from(restored.bookmarks, item => item.categoryLabel), ['', 'Non-H', '256', '']);
});
test('Android EhViewer rows preserve gallery identity and bookmark page without importing Android paths', () => {
  const data = new library.LibraryBackup();
  const record = { GID: '7', TOKEN: 'abcdef0123', TIME: '123', TITLE: 'A', CATEGORY: '256', PAGE: '5', KEYWORD: 'artist:test', NAME: 'A' };
  const keys = Object.keys(record);
  const rows = { getColumnIndex: key => keys.indexOf(key), isColumnNull: () => false, getString: i => record[keys[i]] };
  for (const table of ['LOCAL_FAVORITES', 'HISTORY', 'QUICK_SEARCH', 'DOWNLOADS', 'BOOKMARKS']) {
    library.androidRow(rows, table, 'ex', data);
  }
  assert.equal(data.favorites[0].gid, 7);
  assert.equal(data.history[0].site, 'ex');
  assert.equal(data.searches[0].query, 'artist:test');
  assert.equal(data.notes['ex-7'][0].page, 5);
  assert.equal(data.bookmarks[0].categoryLabel, '256');
  assert.equal(data.downloads[0].title, 'A');
});
test('offline routes resume the selected site and never fall through to a network lookup on a gap', async () => {
  const h = harness(['openStoredGalleryInReader', 'loadNativeRoute', 'loadOfflineReader', 'localReaderPageUrl',
    'resolveReaderPageUrlByIndex', 'ensureReaderPagePrepared'], {
    ROUTE_NATIVE_READER: 'reader', GallerySite: { E: 'e' }, downloadRuntime: { readingOrder: [] },
    clampNumber: (v, l, r) => Math.max(l, Math.min(v, r))
  });
  let route;
  Object.assign(h, {
    resumeLocalBooks: true, siteMode: 'e', readerProgressByGallery: new Map([['ex-123', 11]]),
    toNativeSummary: item => item, pushNativeRoute: (...args) => { route = args; },
    stopReaderRuntimeState() {}, createRecordFromSummary: record => ({ ...record, site: 'e' }),
    createNativeDetailFromRecord: record => record, recordHistory() {},
    async loadNativeReaderByPageUrl(url) { this.firstPage = url; },
    createLocalReaderPageIfAvailable: url => url.endsWith('/11') ? { pageIndex: 10 } : undefined
  });
  await h.openStoredGalleryInReader({ ...galleryBase, site: 'ex' });
  await h.loadNativeRoute(...route);
  assert.equal(h.siteMode, 'ex');
  assert.equal(h.firstPage, 'local://reader/123/11');
  assert.equal((await h.ensureReaderPagePrepared(h.firstPage)).pageIndex, 10);
  const missing = await h.resolveReaderPageUrlByIndex(11);
  await assert.rejects(h.ensureReaderPagePrepared(missing), /修复/);
  h.nativeDetail.token = 'offline';
  await assert.rejects(h.ensureReaderPagePrepared(missing), /重新导入/);
});
test('badge calculation is site-specific and honors independent visibility controls', () => {
  const h = harness(['galleryBadges'], { DOWNLOAD_STATUS_DONE: 'done' });
  Object.assign(h, { siteMode: 'e', showLibraryBadges: true, showReadingBadges: true, localFavorites: [galleryBase],
    readerProgressByGallery: new Map([['e-123', 10], ['ex-123', 40]]),
    downloadItemsSource: () => [{ ...galleryBase, status: 'done' }] });
  assert.equal(h.galleryBadges([galleryBase])['123'], '已收藏 · 已下载 · 第10页');
  h.showLibraryBadges = false;
  assert.equal(h.galleryBadges([galleryBase])['123'], '第10页');
  h.siteMode = 'ex';
  assert.equal(h.galleryBadges([galleryBase])['123'], '已读');
  h.showReadingBadges = false;
  assert.equal(h.galleryBadges([galleryBase])['123'], '');
});
test('comment forms distinguish create and edit, require edit permission, and check the returned HTML', async () => {
  const calls = [];
  const api = run([
    onlyFns(native, ['decodeHtml','stripTags','escapeRegex','extractDivByClass','extractCommentActionLink',
      'parseCommentScore','parseGalleryCommentSegment','parseGalleryComments','inlineFavorite']),
    native.match(/const COMMENT_ANCHOR_SPLIT_PATTERN:.*;/)[0],
    'class NativeEhClient {', extract(native, '  public static async submitGalleryComment(', '\n  }'), '}',
    ';({NativeEhClient, inlineFavorite})'
  ].join('\n'), { EhUrl: { galleryComments: () => 'comments' }, COMMENT_PATTERN: /x^/ });
  assert.equal(api.inlineFavorite('<div id="posted_7" style="background-color:rgba(240,0,0,.3)">', 7), true);
  assert.equal(api.inlineFavorite('<div id="posted_7" style="background-color:rgba(240,0,0,.3)">', 8), false);
  api.NativeEhClient.requestFormUrlEncoded = async (_url,_site,_referer,form) => {
    calls.push(form.map(field => [field.name,field.value]));
    return '<a name="c12"></a><div class="c4"><a>Edit</a></div><div class="c6">Hello &amp; welcome</div>';
  };
  const info = { ...galleryBase, comments: [] };
  const send = (id, text = 'Hello & welcome') => api.NativeEhClient.submitGalleryComment('e', info, text, id);
  await send(0);
  await assert.rejects(send(12), /权限/);
  info.comments.push({ id:12, editable:true });
  await send(12);
  assert.equal(JSON.stringify(calls), JSON.stringify([[['commenttext_new','Hello & welcome']],
    [['commenttext_edit','Hello & welcome'],['edit_comment','12']]]));
  await assert.rejects(send(12,'different'), /确认/);
});

test('cancelling book import removes only staging data, without publishing a half-book or touching the picker source', async () => {
  const removed = [];
  const operations = [];
  const h = harness(['addLocalBook', 'checkImportActive'], {
    GallerySite: { E:'e' }, DOWNLOAD_STATUS_DONE:'done',
    fileUri: { FileUri: class { name = 'selected.cbz'; } },
    fileIo: {
      mkdtemp: async prefix => prefix + '-fresh',
      rename: async path => operations.push(['rename',path])
    },
    discardTemporaryDirectory: async dir => removed.push(dir),
    importPages: async (uri, _folder, _temp, _out, progress) => {
      assert.equal(uri,'file://docs/original.cbz');
      h.importCancelled = true;
      progress('第 1 页');
    }
  });
  Object.assign(h, {
    preparePublicDownloadDirectory: async () => true,
    findDownloadItem() {}, nowLabel: () => 'today',
    toDownloadItem: row => row, galleryDownloadDir: () => '/public/selected',
    downloadRoot: () => '/public', replaceDownloadItem: item => operations.push(['publish', item])
  });
  await assert.rejects(h.addLocalBook({ cacheDir:'/cache' }, 'file://docs/original.cbz', false), /取消导入/);
  assert.deepEqual(operations, []);
  assert.deepEqual(removed, ['/public/.import-XXXXXX-fresh','/cache/import-XXXXXX-fresh']);
});

test('repair requeues only damaged or missing pages, leaves complete and local-only books alone', async () => {
  const operations = [];
  const h = harness(['repairGalleryDownload','repairMissingPages','downloadKey'], {
    DOWNLOAD_STATUS_PAUSED:'paused', setTimeout,
    readableBookImage: async name => name !== '/book/3',
    fileIo: { rename: async (name, target) => operations.push([name, target]) }
  });
  const current = { ...galleryBase, pages: 4, total: 4, status:'complete' };
  Object.assign(h, {
    scanInProgress:new Set(), isDownloadItemRunning:()=>false, isDownloadItemQueued:()=>false,
    currentDownloadRunGeneration:()=>1, galleryDownloadDir:()=>'/book', toast() {},
    findDownloadItem:()=>current, existingDownloadPath:(_row,i) => i === 1 ? '' : '/book/' + (i+1),
    cloneDownloadItem: row => ({...row}), replaceDownloadItem: row => operations.push(row.status),
    startDownloadItem: row => operations.push(row.downloaded)
  });
  await h.repairGalleryDownload(current);
  assert.equal(operations[0][0], '/book/3');
  assert.match(operations[0][1], /\.damaged-/);
  assert.deepEqual(operations.slice(1), ['paused',2]);
  operations.length = 0;
  await h.repairGalleryDownload({ ...current, token:'offline' });
  assert.equal(operations.length,0);
  h.existingDownloadPath = () => '/complete/1';
  await h.repairGalleryDownload(current);
  assert.equal(operations.length,0);
});

test('private reading leaves history and progress unchanged', () => {
  const h = harness(['recordHistory','persistCurrentReaderProgress']);
  Object.assign(h, { privateBrowsing:true, nativeDetail:galleryBase, nativeReaderPage:{pageIndex:3},
    historyItems:[], readerProgressByGallery:new Map() });
  h.recordHistory(galleryBase);
  h.persistCurrentReaderProgress();
  assert.equal(h.historyItems.length,0);
  assert.equal(h.readerProgressByGallery.size,0);
});
