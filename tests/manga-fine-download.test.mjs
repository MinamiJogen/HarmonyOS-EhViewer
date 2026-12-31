import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { createDownloadRuntime } from './download-runtime-fixture.mjs';
import { assertFineIntro, FineDialog, fineNotices } from './fine-notice-fixture.mjs';

// Exercise the actual dialog actions, queue insertion and resume paths. The file system,
// database, UI and worker are replaced so no gallery images or credentials are accessed.
const read = name => readFileSync(new URL('../entry/src/main/ets/' + name + '.ets', import.meta.url), 'utf8');
const source = read('pages/Index');
const constants = [source, read('download/DownloadModels'), read('constants/AppConstants'), read('download/DownloadQueueView')]
  .join('\n').split('\n')
  .filter(line => /^(?:export )?const (?:DOWNLOAD_STATUS_\w+|DOWNLOAD_VIEW_(?:ACTIVE|DOWNLOADED)|DOWNLOAD_DEFAULT_LABEL|LIBRARY_DOWNLOADS|DOWNLOAD_RUNTIME_CANCEL_KEYS_KEY|MY_PAGE_TRANSLATION|MY_PAGE_FINE)\b/.test(line))
  .join('\n').replace(/^export /gm, '');
const methods = [
  'downloadFineLabel', 'downloadFineCurrent', 'async openDownloadFine', 'effectiveDownloadViewMode',
  'createNativeDetailFromRecord', 'async openStoredGalleryInReader', 'pushMyPageRoute',
  'fineDownloadReady', 'requestFineDownload', 'fineAlert', 'showFinePrompt', 'confirmFineLanguage', 'async confirmFine', 'addGalleryDownload', 'startDownloadItem',
  'downloadKey', 'findDownloadItem', 'findDownloadItemByKey', 'toDownloadItem', 'cloneDownloadItem',
  'normalizeDownloadStatus', 'requiresDownloadImageQuality', 'replaceDownloadItem', 'replaceDownloadItemInternal',
  'isDownloadItemRunning', 'isDownloadItemQueued', 'isDownloadKeyRunningInCurrentProcess',
  'currentDownloadRunGeneration', 'bumpDownloadRunGeneration', 'enqueueDownloadWaitKey', 'enqueueSharedDownloadWaitKey'
].map(name => {
  const start = source.indexOf('\n  private ' + name + '(');
  assert.notEqual(start, -1, name);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
});
const plan = [read('reader/translation/FinePlan'), read('navigation/AppRoutes')].join('\n')
  .replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const script = new vm.Script(stripTypeScriptTypes(plan + '\n' + constants + '\n(class Harness {\n' + methods.join('\n') + '\n})'));
const book = { gid: 42, site: 'e', token: 'a', title: '示例', titleJpn: '', pages: 3, language: 'Japanese', tagGroups: [] };
const key = 'e-42';

function fixture(item, missing = []) {
  const runtime = createDownloadRuntime();
  const dialogs = [];
  const messages = [];
  const actions = [];
  const routes = [];
  const submissions = [];
  const fineJobs = {
    busy: () => false, latest: () => undefined,
    create(record, background, fingerprint, gid, base) {
      actions.push('create');
      submissions.push({ record, gid, base });
      return 'job';
    }
  };
  const Harness = script.runInNewContext({
    fineJobs, createEmptyNativeGalleryDetail: () => ({ tagGroups: [] }),
    downloadRuntime: runtime, IMMERSIVE_DIALOG_MATERIAL: {}, FineDialog, ...fineNotices,
    fineUploadPlan: async () => ({count:1, files:false, waves:false}),
    readFineService: async () => { actions.push('read-key'); return {key:'mock',model:'grok-4.7'}; },
    fineModels: async () => { actions.push('check-key'); return [{id:'grok-4.7', price:6, context:500000}]; },
    fineKeyId: async () => 'id',
    EhUrl: { galleryDetail: () => '' },
    NativeEhClient: { fetchGalleryDetail: async (_site, request) => ({ ...book, gid: request.gid, token: request.token }) },
    clampNumber: (value, min, max) => Math.min(max, Math.max(min, value))
  });
  const app = Object.assign(new Harness(), {
    fineHost: {}, siteMode: 'e', nativeViewMode: 'detail', nativeDetail: book, fineAvailable: () => false,
    fineBase: () => ({ record: book }), trackFineCreation() {},
    updatePopupPageVisible: true, downloadPageDetached: false, shouldShowAppLockOverlay: () => false,
    shouldShowDownloadNavigationMenu: () => true, downloadViewMode: 'downloaded',
    resumeLocalBooks: true, readerProgressByGallery: new Map(), toNativeSummary: record => record,
    pushNativeRoute: (record, mode, url) => routes.push({record, mode, url}),
    sectionForSubPage: () => 3,
    getUIContext: () => ({
      showAlertDialog: options => dialogs.push(options),
      getRouter: () => ({ pushUrl: async route => routes.push(route) })
    }),
    downloadItems: [], downloadRunGenerations: new Map(), downloadWaitKeys: [],
    downloadStartRequestedKeys: new Set(), downloadCancelKeys: new Set(),
    isDownloadKeyCancelled: name => runtime.cancelKeys.has(name),
    isDownloadKeyRemoved: name => runtime.removedKeys.has(name),
    clearDownloadKeyRemoved: name => runtime.removedKeys.delete(name),
    nowLabel: () => 'now', updateRuntimeStringArray() {}, ensureDownloadLabelExists() {},
    saveDownloadItems(items = this.downloadItems) { this.downloadItems = items; },
    downloadItemsSource() { return this.downloadItems.map(row => this.cloneDownloadItem(row)); },
    existingDownloadPath: (entry, index) => missing.includes(index) ? '' : '/book/' + index + '.jpg',
    setDownloadViewMode(mode) { this.view = mode; },
    ensureDownloadWorker() { runtime.workerRunning = true; },
    refreshDownloadRuntimeState() {}, toast: message => messages.push(message),
    promptDownloadImageQuality() { assert.fail('unexpected second quality prompt'); }
  });
  if (item) {
    const complete = app.toDownloadItem(book, 'complete', 'queued', '已完成', '分组', 3, 3);
    app.downloadItems.push({ ...complete, imageQuality: 'compressed', downloadDir: '/book', ...item });
  }
  return { app, runtime, dialogs, messages, actions, fineJobs, routes, submissions,
    confirm: () => dialogs.at(-1).buttons[1].action() };
}

test('download menu confirms the selected gallery, even on another site or for a local import', async () => {
  for (const token of ['b', 'offline']) {
    const { app, actions, dialogs, submissions, confirm } = fixture({
      site: 'ex', gid: 84, token, title: '下载的画廊', pages: 2, total: 3
    });
    const item = app.downloadItems[0];
    assert.equal(app.downloadFineLabel(item), '精翻');
    await app.openDownloadFine(item, ['ex-84']);
    assert.deepEqual(actions, ['read-key', 'check-key']);
    assertFineIntro(dialogs.at(-1));
    confirm();
    assert.deepEqual(actions, ['read-key', 'check-key', 'create']);
    const { record, gid } = submissions[0];
    assert.deepEqual([record.site, record.gid, record.token, record.pages, gid], ['ex', 84, token, 3, 84]);
    assert.equal(app.siteMode, 'e');
    assert.equal(app.nativeDetail, book);
  }
});

test('viewing a completed translation enables it and resumes the selected shelf without calling Grok', async () => {
  const { app, actions, dialogs, routes, runtime, fineJobs } = fixture({ site: 'ex' });
  const item = app.downloadItems[0];
  const job = { record: item, enabled: false };
  fineJobs.latest = (site, gid, token) => site === 'ex' && gid === 42 && token === 'a' ? job : undefined;
  fineJobs.setEnabled = (target, enabled) => { target.enabled = enabled; };
  app.readerProgressByGallery.set('ex-42', 2);
  const order = ['ex-42', 'ex-43'];
  assert.equal(app.downloadFineLabel(item), '查看精翻');
  await app.openDownloadFine(item, order);
  assert.equal(job.enabled, true);
  assert.deepEqual(runtime.readingOrder, order);
  assert.deepEqual(routes, [{record: item, mode: 'reader', url: 'local://book/ex/42/2'}]);
  assert.deepEqual(actions, []);
  assert.deepEqual(dialogs, []);
});

test('an active translation routes to the task tab and never starts a second submission', async () => {
  const { app, actions, routes, fineJobs } = fixture({});
  fineJobs.busy = (site, gid) => site === book.site && gid === book.gid;
  const item = app.downloadItems[0];
  assert.equal(app.downloadFineLabel(item), '查看精翻任务');
  await app.openDownloadFine(item, [key]);
  assert.equal(routes[0].params.myPage, 'fine');
  assert.equal(routes[0].params.fineTasks, '1');
  assert.deepEqual(actions, []);
});

test('a changed download or completed translation invalidates an open payment confirmation', async () => {
  for (const change of [{ downloadDir: '/replacement' }, { token: 'other' }, { createdAt: 'new' }, { total: 4 }, null]) {
    const { app, actions, fineJobs, confirm } = fixture({});
    const item = app.downloadItems[0];
    await app.openDownloadFine(item, [key]);
    if (change) Object.assign(item, change);
    else fineJobs.latest = () => ({id: 'done', record: book});
    confirm();
    assert.deepEqual(actions, ['read-key', 'check-key']);
  }
});

test('a different page count offers an incremental update instead of opening stale lettering', async () => {
  const { app, dialogs, routes, fineJobs, submissions, confirm } = fixture({});
  const older = { id: 'old', record: { ...book, pages: 2 } };
  fineJobs.latest = () => older;
  const item = app.downloadItems[0];
  assert.equal(app.downloadFineLabel(item), '精翻');
  await app.openDownloadFine(item, [key]);
  assertFineIntro(dialogs.at(-1));
  assert.equal(dialogs.at(-1).accept, '更新精翻');
  assert.deepEqual(routes, []);
  confirm();
  assert.equal(submissions[0].base, older);
});

test('detail and reader both require a separate tap and upload confirmation after the download', async () => {
  for (const mode of ['detail', 'reader']) {
    const { app, actions, dialogs, confirm } = fixture();
    app.nativeViewMode = mode;
    await app.confirmFine(false);
    assertFineIntro(dialogs.at(-1));
    confirm();
    assert.deepEqual(actions, []);
    Object.assign(app.downloadItems[0], { status: 'complete', downloaded: book.pages });
    await app.confirmFine(false);
    assert.deepEqual(actions, ['read-key', 'check-key']);
    assertFineIntro(dialogs.at(-1));
    confirm();
    assert.deepEqual(actions, ['read-key', 'check-key', 'create']);
  }
});

test('an incremental update downloads the newer gallery without replacing the previous originals', async () => {
  const { app, actions, confirm } = fixture({ imageQuality: 'original' });
  app.nativeDetail = { ...book, newerVersion: { gid: 43, token: 'b' } };
  await app.confirmFine(true);
  confirm();
  assert.deepEqual(actions, []);
  assert.equal(app.downloadItems.length, 2);
  const [latest, original] = app.downloadItems;
  assert.equal(latest.gid, 43);
  assert.equal(latest.imageQuality, 'compressed');
  assert.equal(original.gid, book.gid);
  assert.equal(original.imageQuality, 'original');
  assert.equal(original.status, 'complete');
});

test('removing a page before final upload confirmation prevents creating a paid task', async () => {
  const missing = [];
  const { app, actions, dialogs, confirm } = fixture({ imageQuality: 'original' }, missing);
  await app.confirmFine(false);
  missing.push(2);
  confirm();
  assert.deepEqual(actions, ['read-key', 'check-key']);
  assert.match(dialogs.at(-1).message, /完整/);
});

test('a new gallery asks once, explains the second tap, and adds one visible standard download only on consent', () => {
  const { app, dialogs, runtime, confirm } = fixture();
  assert.equal(app.fineDownloadReady(book), false);
  app.requestFineDownload(book);
  app.requestFineDownload(book);
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].hint, /标清.*完成后再点.*精翻/);
  assertFineIntro(dialogs[0]);
  assert.equal(app.downloadItems.length, 0);
  confirm();
  confirm();
  assert.equal(app.downloadItems.length, 1);
  assert.equal(app.downloadItems[0].imageQuality, 'compressed');
  assert.equal(app.downloadItems[0].status, 'waiting');
  assert.equal(app.view, 'active');
  assert.equal(runtime.qualityPromptKeys.size, 0);
  assert.deepEqual([...runtime.waitKeys], [key]);
  app.requestFineDownload(book);
  assert.match(dialogs[1].title, /已在下载队列/);
  assert.equal(dialogs[1].buttons, undefined);
});

test('a cancelled, hidden or stale confirmation cannot start or replace a download', () => {
  for (const stop of ['button', 'cancel', 'dismiss', 'hidden', 'locked', 'removed', 'newer', 'quality']) {
    const { app, runtime, dialogs, confirm } = fixture({ status: 'paused', downloaded: 1 });
    app.requestFineDownload(book);
    if (stop === 'button') dialogs[0].buttons[0].action();
    if (stop === 'cancel') dialogs[0].cancel();
    if (stop === 'dismiss') dialogs[0].onDidDisappear();
    if (stop === 'hidden') app.updatePopupPageVisible = false;
    if (stop === 'locked') app.shouldShowAppLockOverlay = () => true;
    if (stop === 'removed') runtime.runGenerations.set(key, 2);
    if (stop === 'newer') app.downloadItems[0].token = 'other';
    if (stop === 'quality') app.downloadItems[0].imageQuality = 'original';
    confirm();
    assert.equal(runtime.qualityPromptKeys.size, 0);
    assert.equal(runtime.waitKeys.length, 0);
    assert.equal(app.downloadItems[0].status, 'paused');
  }
});

test('complete originals and local imports are ready only while every page exists', () => {
  for (const fields of [{ imageQuality: 'original' }, { token: 'offline' }, {}]) {
    const target = { ...book, ...fields };
    const { app } = fixture(fields);
    assert.equal(app.fineDownloadReady(target), true);
    assert.equal(app.fineDownloadReady({ ...target, site: 'ex' }), false);
    assert.equal(app.fineDownloadReady({ ...target, token: 'other' }), false);
    assert.equal(app.fineDownloadReady({ ...target, pages: 0 }), false);
    assert.equal(fixture(fields, [1]).app.fineDownloadReady(target), false);
  }
});

test('repairs missing pages and resumes paused or interrupted entries in their existing quality and group', () => {
  for (const status of ['complete', 'paused', 'failed', 'downloading', 'waiting']) {
    for (const imageQuality of ['original', 'compressed', '']) {
      const { app, runtime, dialogs, confirm } = fixture({ status, imageQuality }, [1]);
      assert.equal(app.fineDownloadReady(book), false);
      app.requestFineDownload(book);
      assert.match(dialogs[0].hint, imageQuality === 'original' ? /原图/ : /标清/);
      confirm();
      assert.equal(app.downloadItems.length, 1);
      const entry = app.downloadItems[0];
      assert.equal(entry.imageQuality, imageQuality || 'compressed');
      assert.equal(entry.label, '分组');
      assert.equal(entry.downloadDir, '/book');
      assert.equal(entry.status, 'waiting');
      if (status === 'complete') assert.equal(entry.downloaded, 2);
      assert.deepEqual([...runtime.waitKeys], [key]);
      assert.equal(app.view, 'active');
    }
  }
});

test('active downloads, incomplete local imports and conflicting versions never start another transfer', () => {
  for (const fields of [{ status: 'downloading' }, { token: 'offline' }, { token: 'other' },
    { total: 5 }, { status: 'deleted' }]) {
    const { app, runtime, dialogs } = fixture(fields, [0]);
    runtime.activeKey = key;
    runtime.workerRunning = true;
    const target = fields.token === 'offline' ? { ...book, token: 'offline' } : book;
    assert.equal(app.fineDownloadReady(target), false);
    app.requestFineDownload(target);
    assert.match(dialogs[0].message, /下载完成后|重新导入|核对画廊版本/);
    assert.equal(dialogs[0].buttons, undefined);
    assert.equal(runtime.waitKeys.length, 0);
  }
});
