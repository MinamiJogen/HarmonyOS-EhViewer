import assert from 'node:assert/strict';
import fs from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const code = path => fs.readFileSync(new URL('../entry/src/main/ets/' + path + '.ets', import.meta.url), 'utf8');
const production = name => code('download/' + name).replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const native = code('ehviewer/EhNative');
const parser = native.slice(native.indexOf('export function newestGalleryVersion('),
  native.indexOf('function mergeDetailHtml(')).replace('export ', '');
const constants = code('constants/AppConstants').match(/^export (const READER_IMAGE_EXTENSIONS:.*)$/m)[1];
const indexPage = code('pages/Index');
const methods = ['checkDownloadUpdate', 'writeDownloadBookSnapshot', 'sourcePageIndex', 'writeDownloadMetadata',
  'galleryDirectoryIdentity', 'downloadKey', 'toNativeSummary'].map(name => {
    const start = indexPage.search(new RegExp('\\n  private (?:async )?' + name + '\\('));
    assert.ok(start > 0, name);
    return indexPage.slice(start, indexPage.indexOf('\n  private ', start + 1));
  }).join('\n');
const script = stripTypeScriptTypes('(() => {\n' + constants + '\n' + parser +
  ['GalleryDownloadDirectory', 'DownloadVersion', 'OriginalDownloadPages', 'DownloadReuse'].map(production).join('\n') +
  '\nconst DOWNLOAD_STATUS_DONE = "complete", DOWNLOAD_STATUS_DOWNLOADING = "downloading";' +
  '\nconst DOWNLOAD_INFO_FILENAME = ".ehviewer", DOWNLOAD_INFO_HEADER = "csv";' +
  '\nclass Worker {\n' + methods + '\n}\nreturn { Worker, newestGalleryVersion, indexedGalleryPages, readGalleryPageIndex, reusablePageIndices, copyMatchingDownload,' +
  ' ownsGalleryDirectory, acceptsGalleryQuality, removeManagedGalleryFiles, existingGalleryIndex,' +
  ' verifiedOriginalDownloadPath, recordOriginalDownloadPage };\n})()');

const fixture = (overrides = {}, extra = {}) => vm.runInNewContext(script, {
  ...extra, url: { URL }, fileIo: {
    copyFile, listFileSync: fs.readdirSync,
    statSync: path => typeof path === 'number' ? fs.fstatSync(path) : fs.statSync(path), lstatSync: fs.lstatSync,
    unlinkSync: fs.unlinkSync, rmdirSync: fs.rmdirSync, renameSync: fs.renameSync, accessSync: fs.existsSync,
    readTextSync: path => fs.readFileSync(path, 'utf8'), OpenMode: { READ_WRITE: 2, CREATE: 64, TRUNC: 512 },
    openSync: path => ({ fd: fs.openSync(path, 'w+') }), writeSync: fs.writeSync, closeSync: fs.closeSync,
    ...overrides
  }
});
const item = (gid, quality = 'compressed') => ({
  gid, token: 'aabbccddee', site: 'e', title: 'Example', imageQuality: quality, pages: 3, total: 3
});

test('version detection reads the dedicated banner, ignores older and unrelated links, and selects the newest ID', () => {
  const { newestGalleryVersion } = fixture();
  const html = '<a href="/g/800/abcdefaaaa/">parent</a><div id="gnd"><p>Updated</p>' +
    '<a\n href="https://e-hentai.org/g/400/0123456789/">new</a>' +
    '<a href="/g/399/bbbbaaaaaa/">other</a><a href="https://example.org/g/401/1111111111/">foreign</a>' +
    '<a data-href="/g/600/bbbbaaaaaa/">data</a></div><a href="/g/900/abcdeffedc/">comment</a>';
  assert.equal(newestGalleryVersion(html, 12).gid, 400);
  assert.equal(newestGalleryVersion(html, 12).token, '0123456789');
  assert.equal(newestGalleryVersion(html, 400), undefined);
  assert.equal(newestGalleryVersion(html.replace('id="gnd"', 'data-id="gnd"'), 12), undefined);
  assert.equal(newestGalleryVersion(html.replace('https://e-hentai.org', 'https://exhentai.org'), 12).gid, 400);
});

test('only exact page keys can move across revisions, including reordered pages and gaps', () => {
  const { indexedGalleryPages, reusablePageIndices, readGalleryPageIndex } = fixture();
  const old = indexedGalleryPages(item(30), ['/s/1234512345/30-1', '', '/s/abcdef1234/30-3']);
  const next = indexedGalleryPages(item(31), ['https://e-hentai.org/s/abcdef1234/31-1',
    '/s/aabbccddee/31-2', '/s/1234512345/31-3', '/s/1234512345/31-1', '/s/1234512345/30-5']);
  assert.deepEqual([...reusablePageIndices(old, next)], [2, -1, 0, -1, -1]);
  for (const change of [{ imageQuality: 'original' }, { imageQuality: '' }, { site: 'ex' },
    { token: 'offline' }, { gid: 30 }]) {
    assert.deepEqual([...reusablePageIndices(old, { ...next, ...change })], [-1, -1, -1, -1, -1]);
  }
  assert.ok(readGalleryPageIndex(JSON.stringify(old), item(30)));
  for (const candidate of ['{', JSON.stringify({ ...old, ids: ['bad'] }),
    JSON.stringify({ ...old, site: 'ex' }), JSON.stringify({ ...old, imageQuality: 'original' })]) {
    assert.equal(readGalleryPageIndex(candidate, item(30)), undefined);
  }
});

function galleries(t, quality = 'compressed') {
  const root = fs.mkdtempSync(join(tmpdir(), 'eh-version-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const make = gid => {
    const entry = { ...item(gid, quality), downloadDir: join(root, 'book-' + gid) };
    fs.mkdirSync(entry.downloadDir);
    fs.writeFileSync(join(entry.downloadDir, '.e-harmony-gallery.json'), JSON.stringify(entry));
    fs.writeFileSync(join(entry.downloadDir, '.e-harmony-book.json'), JSON.stringify(entry));
    return entry;
  };
  const source = make(30);
  const target = make(31);
  const src = join(source.downloadDir, '00000001.jpg');
  const dest = join(target.downloadDir, '00000003.jpg');
  fs.writeFileSync(src, 'image');
  return { source, target, src, dest, root };
}

test('same-quality reuse copies bytes without moving or overwriting pages', async t => {
  const { copyMatchingDownload, acceptsGalleryQuality } = fixture();
  const { source, target, src, dest } = galleries(t);
  assert.ok(!acceptsGalleryQuality(source.downloadDir, 'original'));
  assert.ok(acceptsGalleryQuality(source.downloadDir, 'compressed'));
  assert.ok(await copyMatchingDownload(source, 0, src, target, 2, () => true));
  assert.equal(fs.readFileSync(dest, 'utf8'), 'image');
  fs.writeFileSync(dest, 'new image');
  assert.ok(!await copyMatchingDownload(source, 0, src, target, 2, () => true));
  assert.equal(fs.readFileSync(dest, 'utf8'), 'new image');
  assert.equal(fs.readFileSync(src, 'utf8'), 'image');
});

test('missing receipts prevent original reuse, verified originals receive a fresh target receipt', async t => {
  const { copyMatchingDownload, verifiedOriginalDownloadPath, recordOriginalDownloadPage } = fixture();
  const { source, target, src, dest } = galleries(t, 'original');
  assert.ok(!await copyMatchingDownload(source, 0, src, target, 2, () => true));
  assert.ok(recordOriginalDownloadPage(source.downloadDir, source, 0,
    { path: src, bytes: 5, sourceUrl: 'https://cdn.example.org/original.jpg' }));
  assert.ok(await copyMatchingDownload(source, 0, src, target, 2, () => true));
  assert.equal(verifiedOriginalDownloadPath(target.downloadDir, target, 2), dest);
  assert.equal(verifiedOriginalDownloadPath(target.downloadDir, source, 2), '');
  assert.equal(verifiedOriginalDownloadPath(source.downloadDir, source, 0), src);
});

test('cancellation or a partial copy never publishes an incomplete image', async t => {
  const { source, target, src, dest } = galleries(t);
  for (const cancel of [true, false]) {
    let active = true;
    const { copyMatchingDownload } = fixture({ copyFile: async (_, path) => {
      fs.writeFileSync(path, cancel ? 'image' : 'x');
      if (cancel) active = false;
    } });
    assert.ok(!await copyMatchingDownload(source, 0, src, target, 2, () => active));
    assert.ok(!fs.existsSync(dest));
    assert.ok(!fs.existsSync(dest + '.reuse.tmp'));
  }
});

test('file deletion requires matching identity and leaves other files, directories and symlinks untouched', t => {
  const { removeManagedGalleryFiles } = fixture();
  const { source, target, src, root } = galleries(t);
  const foreign = join(source.downloadDir, 'notes.txt');
  const foreignPage = join(source.downloadDir, '00000004.jpg');
  const link = join(source.downloadDir, '00000002.jpg');
  fs.writeFileSync(foreign, 'keep');
  fs.writeFileSync(foreignPage, 'keep');
  fs.symlinkSync(foreign, link);
  fs.symlinkSync(source.downloadDir, join(root, 'redirect'));
  assert.ok(!removeManagedGalleryFiles(source.downloadDir, target, 3));
  assert.ok(!removeManagedGalleryFiles(join(root, 'redirect'), source, 3));
  assert.ok(fs.existsSync(src));
  assert.ok(removeManagedGalleryFiles(source.downloadDir, source, 3));
  assert.ok(!fs.existsSync(src));
  assert.equal(fs.readFileSync(link, 'utf8'), 'keep');
  assert.equal(fs.readFileSync(foreignPage, 'utf8'), 'keep');
  assert.ok(removeManagedGalleryFiles(target.downloadDir, target, 3));
  assert.ok(!fs.existsSync(target.downloadDir));
});

test('accepted update uses the old page index in the real worker and downloads only the changed pages', async t => {
  const { source, target, src, dest } = galleries(t);
  source.status = 'complete';
  source.label = '收藏夹';
  const requests = [];
  const { Worker, indexedGalleryPages } = fixture({}, {
    bookKey: item => item.site + '-' + item.gid,
    IMMERSIVE_DIALOG_MATERIAL: 'immersive', downloadRuntime: { updateChecks: new Set() },
    EhUrl: { galleryDetail: (site, gid) => 'gallery/' + site + '/' + gid },
    NativeEhClient: { fetchGalleryDetail: async (_, summary) => {
      requests.push(summary.gid);
      return summary.gid === source.gid ? { ...source, newerVersion: target } : target;
    } }
  });
  fs.writeFileSync(join(source.downloadDir, '.e-harmony-pages.json'), JSON.stringify(indexedGalleryPages(
    source, ['/s/1234512345/30-1', '', '/s/aabbccddee/30-3'])));
  const page = new Worker();
  const saved = new Map();
  let queued;
  Object.assign(page, {
    checkingDownloadUpdate: '', downloadPageDetached: false, reuseDownloadPages: true,
    currentDownloadRunGeneration: () => 1, downloadSiteReady: () => true, toast: () => {},
    findDownloadItemByKey: key => key === 'e-30' ? source : undefined,
    downloadBookTags: [{ key: 'e-30', tags: ['test'] }],
    updateBookTags: (keys, value) => saved.set([...keys][0], value),
    readString: (key, fallback) => saved.get(key) ?? fallback, readBoolean: () => true,
    writeValue: (key, value) => saved.set(key, value),
    getUIContext: () => ({ getPromptAction: () => ({ showDialog: async () => ({ index: 1 }) }) }),
    addGalleryDownload: (record, quality, label) => { queued = [record.gid, quality, label]; },
    ensureLocalDirectory: fs.existsSync, writeLocalTextFile: fs.writeFileSync, downloadCsvLine: () => 'row',
    shouldStopDownload: () => false, isDownloadKeyRemoved: () => false, updateDownloadProgress: () => {},
    existingDownloadPath: (item, index) => {
      const path = join(item.downloadDir, String(index + 1).padStart(8, '0') + '.jpg');
      return fs.existsSync(path) ? path : '';
    }
  });
  await page.checkDownloadUpdate(source);
  assert.deepEqual(requests, [30, 31]);
  assert.deepEqual(queued, [31, 'compressed', '收藏夹']);
  assert.equal(saved.get('e-31'), 'test');
  assert.equal(saved.get('download_update_source_e-31'), 'e-30');
  await page.writeDownloadMetadata(target, target.downloadDir,
    ['/s/fffff00000/31-1', '/s/aabbccddee/31-2', '/s/1234512345/31-3'], 1);
  assert.equal(fs.readFileSync(dest, 'utf8'), fs.readFileSync(src, 'utf8'));
  assert.deepEqual([0, 1, 2].filter(index => !page.existingDownloadPath(target, index)), [0, 1]);
  assert.deepEqual(requests, [30, 31]);
  target.status = 'complete';
  await page.writeDownloadMetadata(target, target.downloadDir);
  assert.equal(saved.get('download_update_source_e-31'), '');
  assert.deepEqual(JSON.parse(fs.readFileSync(join(target.downloadDir, '.e-harmony-book.json'), 'utf8')), target);
  await page.checkDownloadUpdate({ ...source, token: 'offline' });
  assert.deepEqual(requests, [30, 31]);
});
