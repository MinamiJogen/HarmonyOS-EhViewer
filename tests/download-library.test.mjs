import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

function source(path) {
  return readFileSync(new URL('../entry/src/main/ets/' + path + '.ets', import.meta.url), 'utf8');
}
function moduleSource(path) {
  return source('download/' + path).replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '');
}
const index = source('pages/Index');
function method(name) {
  const start = index.search(new RegExp('\\n  private (?:async )?' + name + '\\('));
  assert.ok(start !== -1, name);
  return index.slice(start, index.indexOf('\n  private ', start + 1));
}
const view = source('download/DownloadQueueView');
function viewHandler(name) {
  const start = view.indexOf('  private ' + name + '(');
  assert.ok(start !== -1, name);
  return view.slice(start, view.indexOf('\n  private ', start + 1));
}
const harness = stripTypeScriptTypes(
  '(() => {\n' + moduleSource('DownloadModels') + moduleSource('DownloadLibrary') +
  '\nconst downloadRuntime = { waitKeys: [], queueOrder: [], readingOrder: [], updateChecks: new Set() };\n' +
  'class Actions {\n' + ['performDownloadLibraryAction', 'orderedDownloadKeys', 'setDownloadOrder',
    'updateBookTags', 'changeDownloadGroup', 'confirmDownloadRemoval', 'removeSelectedDownloads',
    'downloadGroupNames', 'nextRunnableDownload'].map(method).join('\n') +
  ['openSheet', 'moveQueue'].map(viewHandler).join('\n') +
  '\n}\nreturn { Actions, downloadRuntime, bookKey, downloadReadingState, modifyBookTags, readBookTags,' +
  ' downloadQueueKeys, parseQueueOrder, reorderDownloads, projectDownloads };\n})()');
function fixture() {
  return vm.runInNewContext(harness, { IMMERSIVE_DIALOG_MATERIAL: 'dialog' });
}
const book = (gid, overrides = {}) => ({
  site: 'e', gid, token: 'aabbccddee', title: 'Gallery ' + gid, status: 'complete',
  pages: 20, total: 20, downloaded: 20, uploader: 'Ada', categoryLabel: 'Manga',
  language: '日语', label: '默认', titleJpn: '', createdAt: '2026-06-0' + gid,
  updatedAt: '2026-06-0' + gid, rating: gid, ...overrides
});
const plain = value => JSON.parse(JSON.stringify(value));
const form = { completed: true, status: 0, query: '', label: '', tag: '', sort: 0 };

test('the shelf combines custom tags, groups, search words, read status and sort without changing the source', () => {
  const { projectDownloads, bookKey } = fixture();
  const books = [book(1, { label: '归档' }), book(1, { site: 'ex', label: '归档' }), book(2),
    book(3, { token: 'offline', pages: 35, total: 35 }), book(4, { status: 'deleted' }),
    book(5, { status: 'paused' })];
  const tags = new Map([['ex-1', ['收藏', '待读']]]);
  const page = item => item.gid === 1 ? 2 : item.gid === 2 ? 20 : 0;
  const select = filter => plain(projectDownloads(books, { ...form, ...filter }, [], tags, page).map(bookKey));
  assert.deepEqual(select({ query: 'ADA 日语 收藏', label: '归档', tag: '待读', status: 2 }), ['ex-1']);
  assert.deepEqual(select({ status: 1 }), ['e-3']);
  assert.deepEqual(select({ status: 3 }), ['e-2']);
  assert.deepEqual(select({ sort: 6 }), ['e-3', 'e-1', 'ex-1', 'e-2']);
  assert.deepEqual(select({ completed: false, status: 3 }), ['e-5']);
  assert.equal(books[0].gid, 1);
  assert.equal(books[5].gid, 5);
});

test('tag add, remove and replace preserve sibling books and survive bad preference data', () => {
  const { modifyBookTags, readBookTags } = fixture();
  const both = new Set(['e-1', 'ex-1']);
  let tags = modifyBookTags([], both, '长篇，日语、 长篇', 'set');
  tags = modifyBookTags(tags, new Set(['ex-1']), '短篇,推荐', 'add');
  tags = modifyBookTags(tags, both, '日语', 'remove');
  assert.deepEqual(plain(readBookTags(JSON.stringify(tags))), [
    { key: 'e-1', tags: ['长篇'] }, { key: 'ex-1', tags: ['长篇', '短篇', '推荐'] }
  ]);
  assert.deepEqual(plain(modifyBookTags(tags, new Set(['e-1']), '', 'set')), [plain(tags[1])]);
  assert.deepEqual(plain(readBookTags('{')), []);
});

function controller() {
  const { Actions, downloadRuntime: runtime } = fixture();
  const page = new Actions();
  const settings = new Map();
  const notices = [];
  const saved = [];
  const removed = [];
  const files = [];
  const generations = new Map();
  const books = [book(1, { status: 'downloading' }), book(2, { status: 'waiting' }),
    book(3, { status: 'paused' }), book(4, { status: 'waiting' }), book(5, { token: 'offline' })];
  runtime.waitKeys = ['e-2', 'e-4'];
  Object.assign(page, {
    downloadQueueRevision: 0, downloadItems: books, downloadLabels: [{ label: '默认' }], downloadBookTags: [],
    downloadItemsSource: () => page.downloadItems, activeDownloadRuntimeKey: () => 'e-1',
    readString: (key, fallback) => settings.get(key) ?? fallback, writeValue: (key, value) => settings.set(key, value),
    publishDownloadRuntimeStorage() {}, nowLabel: () => 'now', saveDownloadLabels() {}, writeDownloadBookSnapshot() {},
    saveDownloadItems: () => saved.push([...page.downloadItems]), refreshDownloadRuntimeState() {},
    reconcileDownloadViewMode() {}, toast: text => notices.push(text),
    ensureDownloadLabelExists: label => {
      if (!page.downloadLabels.some(entry => entry.label === label)) page.downloadLabels.push({ label });
    },
    isDownloadItemRunning: item => item.gid === 1,
    findDownloadItemByKey: key => page.downloadItems.find(item => 'e-' + item.gid === key),
    isDownloadItemQueued: item => runtime.waitKeys.includes('e-' + item.gid),
    enqueueDownloadWaitKey: key => { runtime.waitKeys = [key, ...runtime.waitKeys.filter(v => v !== key)]; },
    currentDownloadRunGeneration: key => generations.get(key) ?? 1,
    bumpDownloadRunGeneration: key => generations.set(key, (generations.get(key) ?? 1) + 1),
    clearDownloadTransferProgress() {}, cancelDownloadActiveRequests() {},
    scheduleDownloadItemDelete: item => removed.push(item.gid),
    removeDownloadedFilesForItem: item => { files.push(item.gid); return true; }
  });
  return { page, runtime, saved, settings, removed, files, notices, books };
}

test('drag order changes the actual waiting list, preserves the active item and leaves paused jobs stopped', () => {
  const { page, runtime, settings } = controller();
  const { reorderDownloads, parseQueueOrder } = fixture();
  const list = ['e-2', 'e-3', 'e-4'];
  const reordered = reorderDownloads(list, 2, 0);
  page.performDownloadLibraryAction('order', [...reordered, 'missing', 'e-5'], '');
  assert.deepEqual(plain(runtime.waitKeys), ['e-4', 'e-2']);
  assert.deepEqual(plain(parseQueueOrder(settings.get('download_queue_order'))), ['e-1', 'e-4', 'e-2', 'e-3']);
  page.performDownloadLibraryAction('next', ['e-2'], '');
  assert.deepEqual(plain(runtime.waitKeys), ['e-2', 'e-4']);
  assert.deepEqual(list, ['e-2', 'e-3', 'e-4']);
  assert.deepEqual(plain(reorderDownloads(list, 3, 1)), list);
});

test('the production drag callback pins the running book and changes the next job chosen by the worker', () => {
  const { page, runtime, books } = controller();
  const block = view.slice(view.indexOf('private OrderContent('), view.indexOf('private LibrarySheet('));
  assert.match(block, /List\([\s\S]+ForEach\(this\.movableKeys[\s\S]+ListItem\([\s\S]+\.onMove\(.*this\.moveQueue\(from, to\)/);
  runtime.cancelKeys = new Set();
  runtime.startRequestedKeys = new Set();
  Object.assign(page, {
    itemsByKey: new Map(books.map(item => ['e-' + item.gid, item])), selected: [], queueKeys: page.orderedDownloadKeys(),
    isItemRunning: page.isDownloadItemRunning, downloadCancelKeys: new Set(), downloadStartRequestedKeys: new Set(),
    onLibraryAction: (action, keys, value) => page.performDownloadLibraryAction(action, keys, value)
  });
  page.openSheet('queue');
  assert.deepEqual(plain(page.movableKeys), ['e-2', 'e-4', 'e-3']);
  page.moveQueue(2, 0);
  assert.deepEqual(plain(page.orderedDownloadKeys()), ['e-1', 'e-3', 'e-2', 'e-4']);
  page.moveQueue(2, 1);
  assert.equal(page.nextRunnableDownload().gid, 4);
  assert.equal(page.nextRunnableDownload().gid, 2);
  assert.equal(page.nextRunnableDownload(), undefined);
  assert.equal(books[2].status, 'paused');
});

test('moving, renaming and deleting a group preserves its books, active status and local files', () => {
  const { page, files } = controller();
  page.performDownloadLibraryAction('move', ['e-1', 'e-5'], '新分组');
  page.performDownloadLibraryAction('rename', ['新分组'], '工作');
  assert.equal(page.downloadItems[0].label, '工作');
  assert.equal(page.downloadItems[0].status, 'downloading');
  assert.equal(page.downloadItems[4].label, '工作');
  page.performDownloadLibraryAction('deleteGroup', [], '工作');
  assert.ok(page.downloadItems.every(item => item.label === '默认'));
  assert.deepEqual(plain(page.downloadGroupNames()), ['默认']);
  assert.deepEqual(files, []);
});

test('the removal dialog cannot erase files by default, while explicit file deletion needs two confirmations', async () => {
  for (const [answers, records, deleted] of [
    [[0], [], []], [[1], [2, 5], []], [[2, 0], [], []], [[2, 1], [2, 5], [2, 5]]
  ]) {
    const { page, books, removed, files } = controller();
    page.getUIContext = () => ({ getPromptAction: () => ({ showDialog: async options => {
      assert.equal(options.systemMaterial, 'dialog');
      return { index: answers.shift() };
    } }) });
    await page.confirmDownloadRemoval([books[1], books[4]]);
    assert.deepEqual(removed, records);
    assert.deepEqual(files, deleted);
    assert.equal(answers.length, 0);
  }
});

test('a resumed task invalidates an old confirmation before any deletion or queue change', async () => {
  const { page, books, removed, files, notices } = controller();
  page.getUIContext = () => ({ getPromptAction: () => ({ showDialog: async () => {
    page.bumpDownloadRunGeneration('e-2');
    return { index: 1 };
  } }) });
  await page.confirmDownloadRemoval([books[1]]);
  assert.deepEqual(removed, []);
  assert.deepEqual(files, []);
  assert.equal(notices.length, 1);
});
