import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Execute the actual component watchers, action callbacks and routed Index
// methods. The fixture supplies the UI event loop, file system and worker.
const source = name => readFileSync(new URL('../entry/src/main/ets/' + name + '.ets', import.meta.url), 'utf8');
const view = source('download/DownloadQueueView');
const index = source('pages/Index');
const reader = source('reader/ReaderLayout');
const component = view.slice(view.indexOf('export struct DownloadQueueView {'));
const fields = component.slice(component.indexOf('{') + 1, component.indexOf('\n  @Builder'))
  .replace(/@(?:Prop|State|BuilderParam)\b\s*/g, '').replace(/@Watch\('[^']*'\)\s*/g, '');
const watchers = new Map([...component.matchAll(/@Watch\('([^']+)'\)\s+(\w+)\s*:/g)]
  .map(([, method, prop]) => [prop, method]));
const model = ['DownloadModels', 'DownloadLibrary'].map(name =>
  source('download/' + name).replace(/^import [\s\S]*?;$/gm, '').replace(/^export /gm, '')).join('\n');
const nextBook = reader.slice(reader.indexOf('export function nextReaderBookKey'),
  reader.indexOf('export function passesReaderEnd')).replace('export ', '');
function method(name) {
  const start = index.search(new RegExp('\\n  private (?:async )?' + name + '\\('));
  assert.notEqual(start, -1, name);
  return index.slice(start, index.indexOf('\n  }', start) + 4);
}
const readBinding = method('DownloadQueueSection').match(/onRead: (.*),\n/)[1];
const pageMethods = ['performDownloadLibraryAction', 'openStoredGalleryInReader', 'openStoredGalleryInNative',
  'readerCanTakeInput', 'shouldShowAppLockOverlay', 'nextReaderBook', 'downloadItemsSource', 'addLocalBook'].map(method).join('\n');
const harness = stripTypeScriptTypes('(() => {\n' + model + nextBook +
  '\nclass View {\n' + fields + '\n}\nclass Page {\n' + pageMethods +
  '\nreadFromShelf() { return ' + readBinding + '; }\n}\nreturn { View, Page, bookKey };\n})()');

const book = (gid, status = 'complete', overrides = {}) => ({
  gid, site: 'e', status, label: '默认', title: 'Book ' + gid, createdAt: String(gid), pages: 12, total: 12,
  token: status === 'complete' ? 'offline' : 'aabbccddee', ...overrides
});
function fixture(items, viewMode = 'active') {
  const runtime = { readingOrder: [], itemsInitialized: true, itemsSnapshot: items };
  const { View, Page, bookKey } = vm.runInNewContext(harness, {
    Scroller: class {}, Curve: { EaseOut: 1 }, Edge: { Top: 'top' }, $r: key => key, IMMERSIVE_MENU_MATERIAL: 'menu',
    downloadRuntime: runtime, ROUTE_NATIVE_READER: 'reader',
    DOWNLOAD_VIEW_DOWNLOADED: 'downloaded', DOWNLOAD_VIEW_ACTIVE: 'active', GallerySite: { E: 'e' },
    fileUri: { FileUri: class { constructor(uri) { this.name = uri.split('/').pop(); } } },
    fileIo: { mkdtemp: async path => path, accessSync: () => false, async rename() {} },
    importPages: async () => ['1.png', '2.png'], writeGalleryDirectoryIdentity: () => true,
    util: { TextEncoder: class { encodeInto(value) { return new TextEncoder().encode(value); } } },
    writeBytes: async () => {}, discardTemporaryDirectory: async () => {}
  });
  const actions = [];
  const opened = [];
  const progress = new Map();
  const page = Object.assign(new Page(), {
    downloadItems: items, readerAutoNextBook: true, siteMode: 'e', offlineReaderActive: true, updatePopupPageVisible: true,
    readerProgressByGallery: progress, nativeViewMode: 'reader', toNativeSummary: item => item,
    downloadKey: (gid, site) => site + '-' + gid, isDownloadKeyRemoved: () => false,
    cloneDownloadItem: item => ({ ...item }), downloadDisplayItem: item => item,
    pushNativeRoute(item) { this.nativeDetail = item; this.siteMode = item.site; },
    async loadOfflineReader(item) {
      this.nativeDetail = item;
      this.siteMode = item.site;
      opened.push(bookKey(item));
    },
    persistCurrentReaderProgress() {}, stopReaderAutoTransfer() {}, readerBookId: () => '', toast() {},
    preparePublicDownloadDirectory: async () => true, checkImportActive() {}, findDownloadItem: () => undefined,
    toDownloadItem: (record, status, createdAt, label) => ({ ...record, status, createdAt, label }),
    nowLabel: () => '2026', downloadRoot: () => 'books', galleryDownloadDir: item => 'books/' + item.gid,
    fileUri: path => path, galleryDirectoryIdentity: bookKey,
    replaceDownloadItem(item) { set('items', [item, ...runtime.itemsSnapshot]); }
  });
  const queue = Object.assign(new View(), {
    items, viewMode, pageFor: item => progress.get(bookKey(item)) || 0,
    getUIContext: () => ({ animateTo: (_, fn) => fn() }), onRead: page.readFromShelf(),
    onLibraryAction(action, keys, value) {
      if (action === 'readingOrder') page.performDownloadLibraryAction(action, keys, value);
      else actions.push([action, [...keys], value]);
    }
  });
  queue.aboutToAppear();
  function set(prop, value) {
    if (prop === 'items') runtime.itemsSnapshot = value;
    queue[prop] = value;
    assert.ok(watchers.has(prop), 'Missing production watcher for ' + prop);
    queue[watchers.get(prop)]();
  }
  return { queue, page, set, actions, progress, opened, runtime };
}

test('shelf title commands reopen filters and reach selection, groups and random reading from any scroll position', () => {
  const { queue, set } = fixture([book(1), book(2)], 'downloaded');
  const result = [];
  let menu;
  queue.getUIContext = () => ({
    animateTo: (_, fn) => fn(),
    getPromptAction: () => ({ showActionMenu: (options, select) => { menu = { options, select }; } })
  });
  queue.downloadedScroller.scrollEdge = edge => result.push(edge);
  queue.onRead = item => result.push(item.gid);
  for (const request of [1, 2]) {
    set('filterSignal', request);
    assert.equal(queue.sheet, 'filters');
    assert.equal(queue.sheetVisible, true);
    queue.sheetVisible = false;
  }
  queue.query = 'Book 2';
  set('manageSignal', 1);
  assert.deepEqual(Array.from(menu.options.buttons, b => b.text), ['管理分组', '多选管理', '随机阅读']);
  menu.select(undefined, { index: 2 });
  assert.deepEqual(result, [2]);
  set('manageSignal', 2);
  menu.select(undefined, { index: 1 });
  assert.equal(queue.editing, true);
  assert.deepEqual(result, [2, 'top']);
  queue.endEditing();
  queue.query = 'no results';
  set('manageSignal', 3);
  assert.deepEqual(Array.from(menu.options.buttons, b => b.text), ['管理分组']);
  menu.select(undefined, { index: 0 });
  assert.equal(queue.sheet, 'groups');
  assert.equal(queue.sheetVisible, true);
});

test('both sides of a partial swipe keep their own rows and only a committed switch clears editing', () => {
  const items = [book(1), book(2, 'waiting'), book(3), book(4, 'paused')];
  const shelf = fixture(items, 'downloaded');
  const tasks = fixture(items, 'active');
  const ids = view => Array.from(view.queue.projected(), row => row.gid);
  tasks.set('isCurrent', false);
  shelf.queue.query = 'Book 3';
  shelf.queue.toggleSelection(items[2]);
  assert.deepEqual(ids(shelf), [3]);
  assert.deepEqual(ids(tasks), [2, 4]);
  assert.equal(shelf.queue.editing, true);
  shelf.set('isCurrent', false);
  tasks.set('isCurrent', true);
  assert.equal(shelf.queue.editing, false);
  assert.equal(shelf.queue.query, '');
  tasks.queue.query = 'Book 2';
  assert.deepEqual(ids(shelf), [3, 1]);
  assert.deepEqual(ids(tasks), [2]);
});

test('a cancelled or stale title action cannot edit the queue or an empty shelf', () => {
  const { queue, set } = fixture([book(1)], 'downloaded');
  let choose;
  queue.getUIContext = () => ({
    getPromptAction: () => ({ showActionMenu: (_, select) => { choose = select; } })
  });
  set('manageSignal', 1);
  choose(new Error('cancelled'));
  assert.equal(queue.sheetVisible, false);
  set('manageSignal', 2);
  set('isCurrent', false);
  choose(undefined, { index: 0 });
  set('filterSignal', 1);
  assert.equal(queue.sheetVisible, false);
  set('isCurrent', true);
  set('items', [book(2, 'waiting')]);
  set('filterSignal', 2);
  assert.equal(queue.sheetVisible, false);
});

test('a waiting task that starts in another route is no longer a bulk remove target', () => {
  const { queue, set, actions } = fixture([book(1, 'waiting'), book(2, 'waiting'), book(3, 'paused')]);
  queue.filter = 1;
  queue.projected().forEach(item => queue.toggleSelection(item));
  set('items', [book(1, 'downloading'), book(2, 'waiting'), book(3, 'paused')]);
  assert.deepEqual([...queue.selected], ['e-2']);
  queue.bulk('remove');
  assert.deepEqual(actions, [['remove', ['e-2'], '']]);
});

test('bulk dispatch checks the latest props even before the watcher runs', () => {
  const { queue, actions } = fixture([book(1, 'waiting'), book(2, 'waiting')]);
  queue.query = 'Book';
  queue.projected().forEach(item => queue.toggleSelection(item));
  queue.items = [book(1, 'waiting', { title: 'Renamed' }), book(2, 'deleted')];
  queue.bulk('start');
  assert.deepEqual(actions, []);
  assert.equal(queue.editing, false);
});

for (const kind of ['tags', 'move']) {
  for (const change of ['removed', 'completed', 'tab']) {
    test(kind + ' discards the draft and ignores a delayed save after ' + change, () => {
      const { queue, set, actions } = fixture([book(1, 'waiting'), book(2, 'paused')]);
      queue.toggleSelection(queue.items[0]);
      queue.openSheet(kind);
      queue.draft = '临时';
      if (change === 'tab') set('isCurrent', false);
      else set('items', change === 'removed' ? [] : [book(1), book(2, 'paused')]);
      assert.equal(queue.editing, false);
      assert.equal(queue.sheetVisible, false);
      assert.equal(queue.draft, '');
      assert.deepEqual([...queue.editKeys], []);
      queue.perform(kind, '临时');
      assert.deepEqual(actions, []);
    });
  }
}

test('a direct card editor closes if its target leaves the active group before submit', () => {
  const { queue, actions } = fixture([book(1)], 'downloaded');
  queue.group = '默认';
  queue.openSheet('tags', queue.items[0]);
  queue.items = [book(1, 'complete', { label: '归档' })];
  queue.perform('tags', '旧记录');
  assert.equal(queue.sheetVisible, false);
  assert.deepEqual(actions, []);
});

test('a tag change cannot turn a batch edit into a single-book replacement', () => {
  const { queue, set, actions } = fixture([book(1), book(2)], 'downloaded');
  const entries = [1, 2].map(gid => ({ key: 'e-' + gid, tags: ['待阅'] }));
  set('tagEntries', entries);
  queue.tag = '待阅';
  queue.projected().forEach(item => queue.toggleSelection(item));
  queue.openSheet('tags');
  set('tagEntries', entries.slice(1));
  assert.deepEqual([...queue.selected], ['e-2']);
  assert.equal(queue.sheetVisible, false);
  queue.perform('addTags', '新标签');
  assert.deepEqual(actions, []);
  queue.openSheet('tags');
  queue.perform('tags', '新标签');
  assert.deepEqual(actions, [['tags', ['e-2'], '新标签']]);
});

test('an import during unread selection neither selects the new book nor retains a now-read book', async () => {
  const { queue, page, set, progress, actions } = fixture([book(1), book(2)], 'downloaded');
  queue.filter = 1;
  queue.projected().forEach(item => queue.toggleSelection(item));
  await page.addLocalBook({ cacheDir: 'cache' }, 'file:///new.cbz', false);
  assert.equal(queue.projected().length, 3);
  assert.equal(queue.items[0].token, 'offline');
  assert.equal(queue.items[0].pages, 2);
  progress.set('e-2', 12);
  set('progressRevision', 1);
  queue.bulk('remove');
  assert.deepEqual(actions, [['remove', ['e-1'], '']]);
});

test('shelf order survives a tab change during reading but a history launch starts a new session', async () => {
  const a = book(8, 'complete', { label: '分组' });
  const b = book(9);
  const c = book(7, 'complete', { label: '分组' });
  const { queue, page, set, runtime, opened } = fixture([a, b, c], 'downloaded');
  queue.group = '分组';
  queue.read(a);
  set('isCurrent', false);
  assert.deepEqual([...runtime.readingOrder], ['e-8', 'e-7']);
  await page.nextReaderBook();
  assert.deepEqual(opened, ['e-7']);
  await page.openStoredGalleryInNative(a);
  await page.nextReaderBook();
  assert.deepEqual(opened, ['e-7', 'e-9']);
});

test('auto-advance skips a removed book in the live snapshot without losing the shelf sequence', async () => {
  const { queue, page, set, opened } = fixture([book(8), book(7), book(6)], 'downloaded');
  queue.read(queue.items[0]);
  set('items', [book(8), book(9), book(6)]);
  await page.nextReaderBook();
  assert.deepEqual(opened, ['e-6']);
});
