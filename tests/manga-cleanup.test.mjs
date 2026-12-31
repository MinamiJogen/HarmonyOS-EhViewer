import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const read = path => fs.readFileSync(new URL('../entry/src/main/ets/' + path, import.meta.url), 'utf8');
const index = read('pages/Index.ets');
const constants = read('constants/AppConstants.ets')
  .match(/^export const (?:CACHE_CATEGORY_|READER_CACHE_DIR_NAME|GALLERY_IMAGE_CACHE_DIR_NAME).+$/gm).join('\n');
const cacheRoot = read('reader/translation/MangaCache.ets').match(/export function mangaCacheRoot\([\s\S]*?\n}/)[0];
const session = read('reader/translation/MangaSession.ets').replace(/^import [^;]+;/gm, '');
const methods = [
  'readerCacheRoot', 'galleryImageCacheRoot', 'cacheFileModifiedAtMs', 'formatCacheSize',
  'collectCacheFilesFromPath', 'collectImageSearchCacheFiles', 'collectManagedCacheFiles',
  'cacheFilesSize', 'removeCacheFile', 'removeEmptyCacheDirectories', 'removeEmptyManagedCacheDirectories',
  'refreshCacheMemoryAfterCleanup', 'emptyCacheCleanupResult', 'clearManagedCacheCategory',
  'runCachePolicyCleanup', 'clearReaderCaches', 'clearAllCaches', 'onMangaCacheCleared', 'resetMangaPage'
].map(name => {
  const start = index.indexOf('\n  private ' + name + '(');
  assert.notEqual(start, -1, name);
  return index.slice(start, index.indexOf('\n  }', start) + 4);
}).join('\n');

// Run the callbacks bound to the settings rows so a miswired category fails too.
const actions = ['清理翻译缓存', '清理全部缓存', '清理阅读器缓存', '按策略清理缓存'].map(label => {
  const start = index.indexOf("this.SettingsActionItem('" + label + "'");
  assert.notEqual(start, -1, label);
  return index.slice(start, index.indexOf(');', index.indexOf('\n      }', start)) + 2);
}).join('\n');
const script = new vm.Script(stripTypeScriptTypes([
  constants, cacheRoot, session, 'class Index {', methods, 'bindActions() {', actions, '} }',
  '({ Index, MangaSession, MangaPage, MangaQueue })'
].join('\n').replace(/^export /gm, '')));

function fixture(t, pressure = false) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'manga-cleanup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const paths = {
    translation: 'manga-translations/' + 'a'.repeat(64) + '.json',
    partner: 'manga-translations/' + 'b'.repeat(64) + '.json',
    reader: 'reader-cache/site-123/01.jpg',
    gallery: 'gallery-image-cache/site/cover.jpg',
    search: 'image-search-123.jpg',
    model: 'HY-MT1.5-1.8B-Q4_K_M.gguf',
    choice: 'manga-model-choice',
    download: 'downloads/site-123/01.jpg'
  };
  for (const [key, path] of Object.entries(paths)) {
    paths[key] = join(dir, path);
    fs.mkdirSync(dirname(paths[key]), { recursive: true });
    fs.writeFileSync(paths[key], key);
  }

  // Simulate either expired files or a full disk budget with the reader image newest.
  const now = Date.now();
  const stat = fn => path => {
    const info = fn(path);
    info.mtime = pressure ? now - (path === paths.reader ? 0 : 1000) : 1;
    if (pressure && path === paths.reader) info.size = 65 * 1024 * 1024;
    return info;
  };
  const fileIo = {
    accessSync: fs.existsSync, listFileSync: fs.readdirSync, unlinkSync: fs.unlinkSync,
    rmdirSync: fs.rmdirSync, statSync: stat(fs.statSync), lstatSync: stat(fs.lstatSync)
  };
  const { Index, MangaSession, MangaPage, MangaQueue } = script.runInNewContext({ clearTimeout, fileIo });
  const settings = new Index();
  const rows = new Map();
  Object.assign(settings, {
    abilityFilesDir: () => dir, hasActiveReaderPage: () => false, cancelReaderPrefetchWindow() {}, toast() {},
    cacheMaxSizeMb: 64, cacheRetentionDays: 7, galleryImageCacheVersion: 0, imageSearchPath: paths.search,
    readerImageCache: new Map([[0, { localPath: paths.reader }]]),
    galleryImageCache: new Map([[0, { localPath: paths.gallery }]]), galleryImageInFlight: new Map(),
    SettingsActionItem: (label, action) => rows.set(label, action)
  });
  settings.bindActions();

  // Emulate ArkUI's shared link, leaving the recipient's real watcher and reset logic intact.
  const link = index.match(/@StorageLink\('manga_cache_removal'\)\s+@Watch\('(\w+)'\)\s+private (\w+):/);
  assert.ok(link, 'reader windows must observe translation cache removals');
  const reader = new Index();
  Object.assign(reader, {
    nativeViewMode: 'reader', mangaEnabled: true, mangaRevision: 1,
    mangaJobs: new MangaQueue(), manga: new MangaSession(), mangaPartner: new MangaSession(), mangaStripPages: []
  });
  for (const [i, slot] of [reader.manga, reader.mangaPartner].entries()) {
    slot.visible = true;
    slot.page = new MangaPage(i, 1, 'file://' + paths.reader, [{ text: '你好' }], 'ab'[i].repeat(64));
    reader.mangaStripPages.push(slot.page);
  }
  Object.defineProperty(settings, link[2], {
    set(removal) {
      if (reader[link[2]] === removal) return;
      reader[link[2]] = removal;
      reader[link[1]]();
    }
  });
  return { settings, rows, reader, paths, fileIo };
}

test('translation cleanup never follows links into downloaded galleries', t => {
  const { paths, rows } = fixture(t);
  const downloads = dirname(paths.download);
  const empty = join(downloads, 'empty');
  fs.mkdirSync(empty);
  fs.symlinkSync(downloads, join(dirname(paths.translation), 'link'), 'dir');
  rows.get('清理翻译缓存')();
  assert.equal(fs.existsSync(paths.translation), false);
  assert.equal(fs.readFileSync(paths.download, 'utf8'), 'download');
  assert.ok(fs.existsSync(empty));
});

test('translation cleanup reports partial failure and still removes the other page', t => {
  const { settings, rows, paths, fileIo } = fixture(t);
  fileIo.unlinkSync = path => {
    if (path === paths.translation) throw new Error('permission denied');
    fs.unlinkSync(path);
  };
  rows.get('清理翻译缓存')();
  assert.equal(fs.readFileSync(paths.translation, 'utf8'), 'translation');
  assert.equal(fs.existsSync(paths.partner), false);
  assert.match(settings.cacheMaintenanceStatus, /1 个文件清理失败/);
});

test('a second clear still invalidates a reader with work pending and no files yet', t => {
  const { rows, reader } = fixture(t);
  rows.get('清理翻译缓存')();
  reader.mangaSingle = true;
  const revision = reader.mangaRevision;
  rows.get('清理翻译缓存')();
  assert.equal(reader.mangaRevision, revision + 1);
  assert.equal(reader.mangaSingle, false);
});

for (const [label, removed, pressure] of [
  ['清理翻译缓存', ['translation', 'partner']],
  ['清理全部缓存', ['translation', 'partner', 'reader', 'gallery', 'search']],
  ['清理阅读器缓存', ['reader']],
  ['按策略清理缓存', ['reader', 'gallery', 'search']],
  ['按策略清理缓存', ['reader', 'gallery', 'search'], true]
]) {
  test(label + (pressure ? ' under size pressure' : ''), t => {
    const { settings, rows, reader, paths } = fixture(t, pressure);
    rows.get(label)();
    for (const [key, path] of Object.entries(paths)) {
      if (removed.includes(key)) assert.equal(fs.existsSync(path), false, key);
      else assert.equal(fs.readFileSync(path, 'utf8'), key);
    }
    assert.equal(settings.readerImageCache.has(0), !removed.includes('reader'));
    assert.equal(settings.galleryImageCache.has(0), !removed.includes('gallery'));
    assert.equal(settings.imageSearchPath, removed.includes('search') ? '' : paths.search);
    const cleared = removed.includes('translation');
    assert.equal(reader.mangaRevision, cleared ? 2 : 1);
    assert.equal(reader.mangaEnabled, !cleared);
    assert.equal(reader.manga.visible, !cleared);
    assert.equal(reader.mangaPartner.visible, !cleared);
    assert.equal(reader.mangaStripPages.length, cleared ? 0 : 2);
  });
}
