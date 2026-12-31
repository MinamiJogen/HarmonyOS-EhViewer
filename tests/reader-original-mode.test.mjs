import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
const methods = ['resolveReaderPageUrlByIndex', 'readerDownloadedImageUri', 'loadReaderPageImage', 'localReaderPageUrl',
  'parseReaderPagePosition', 'createLocalReaderPageIfAvailable', 'ensureReaderPagePrepared', 'fetchAndCacheReaderPage',
  'ensureReaderImageCached', 'readerExistingCachedImageUri', 'readerSelectedImageUrl', 'readerImageCacheKey',
  'readerImageCachePath', 'stableHash', 'toggleReaderOriginImage', 'toggleReaderBoolean', 'readableErrorMessage'].map(name => {
  const start = source.search(new RegExp('  private (?:async )?' + name + '\\('));
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
});
const script = stripTypeScriptTypes('(class Reader {\n' + methods.join('\n') + '\n})');
const url = 'https://e-hentai.org/s/1234567890/42-1';
const local = '/books/00000001.jpg';
function fixture() {
  const files = new Set([local]), network = [];
  const Reader = vm.runInNewContext(script, {
    READER_KEY_DOWNLOAD_ORIGIN_IMAGE: 'origin', READER_IMAGE_EXTENSIONS: ['.jpg'],
    fileIo: { accessSync: path => files.has(path), statSync: () => ({ size: 400, isFile: () => true }) },
    verifiedOriginalDownloadPath: () => reader.verified ? local : '',
    NativeEhClient: { async fetchReaderPage(site, pageUrl) {
      network.push(pageUrl);
      if (reader.failHtml) throw Error('metadata');
      return { pageIndex: 0, pageLabel: '1', pageUrl, imageUrl: 'small', originImageUrl: reader.noOriginal ? '' : 'full' };
    } }
  });
  const reader = Object.assign(new Reader(), {
    readerUseOriginImage: false, offlineReaderActive: false, siteMode: 'e', nativeViewMode: 'reader',
    nativeDetail: { gid: 42, token: 'abc', detailUrl: 'detail' }, nativeReaderPage: { pageIndex: 0, pageUrl: url },
    readerPageCache: new Map(), readerPageInFlight: new Map(), readerImageCache: new Map(),
    readerImageInFlight: new Map(), readerPageRetrySkipKeys: new Map(), readerCacheEpoch: 0,
    readerPageSourceGeneration: 1, readerPreloader: { contains: () => true }, readerPreviewForAbsolutePosition: () => ({ pageUrl: url }),
    findDownloadItem() {}, downloadRoot: () => '', legacyGalleryDownloadDirs: () => ['/books'],
    fileUri: path => 'file://' + path, readerGalleryCacheDir: () => '/cache', readerImageExtensionFromUrl: () => '.jpg',
    writeValue: () => true, rebuildReaderPageDataSource() { this.readerPageSourceGeneration++; },
    async downloadReaderImageToCache(page, src, key, path) {
      network.push(src);
      if (src === 'full' && reader.failOriginal) throw Error('not available');
      files.add(path);
      return 'file://' + path;
    }
  });
  return { reader, files, network, load: async () => (await reader.loadReaderPageImage(0)).displayUrl };
}

test('enabling original bypasses pre-existing compressed file metadata, local URLs and file hits', async () => {
  const { reader, network, load } = fixture();
  assert.equal(await load(), 'file://' + local);
  reader.nativeReaderPage.pageUrl = 'local://reader/42/1';
  reader.toggleReaderOriginImage();
  const original = await load();
  assert.match(original, /\/cache\/00000001-origin-/);
  reader.toggleReaderOriginImage();
  assert.equal(await load(), 'file://' + local);
  reader.toggleReaderOriginImage();
  assert.equal(await load(), original);
  assert.deepEqual(network, [url, 'full']);
});

test('offline books and verified originals remain local even when original reading is enabled', async () => {
  const { reader, network, load, files } = fixture();
  reader.toggleReaderOriginImage();
  reader.verified = true;
  assert.equal(await load(), 'file://' + local);
  reader.verified = false;
  reader.offlineReaderActive = true;
  assert.equal(await load(), 'file://' + local);
  files.clear();
  await assert.rejects(load(), /本地图片缺失/);
  assert.deepEqual(network, []);
});

test('failed metadata, missing original link and denied original fall back to a local page', async () => {
  for (const reason of ['failHtml', 'noOriginal', 'failOriginal']) {
    const { reader, files, load } = fixture();
    reader[reason] = true;
    reader.toggleReaderOriginImage();
    assert.equal(await load(), 'file://' + local);
    assert.deepEqual([...files], [local]);
  }
});

test('a network fallback uses a separate file and cannot poison a subsequent original read', async () => {
  const { reader, files, network, load } = fixture();
  files.clear();
  reader.failOriginal = true;
  reader.toggleReaderOriginImage();
  const small = await load();
  assert.match(small, /-image-/);
  reader.failOriginal = false;
  assert.match(await load(), /-origin-/);
  reader.toggleReaderOriginImage();
  assert.equal(await load(), small);
  assert.deepEqual(network, [url, 'full', 'small', 'full']);
});
