import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Run production ReaderInput, Index event handlers, activation, auto-advance
// and book selection with deterministic event sources and no device or files.
const read = path => readFileSync(new URL('../entry/src/main/ets/' + path + '.ets', import.meta.url), 'utf8');
const index = read('pages/Index');
function method(name) {
  const pos = index.search(new RegExp('\\n  (?:private )?(?:async )?' + name + '\\('));
  assert.notEqual(pos, -1, 'Missing Index method ' + name);
  return index.slice(pos, index.indexOf('\n  }', pos) + 4);
}
const fields = index.match(/private readonly readerInput: ReaderInput = [\s\S]*?\n  \}\);/)[0];
const methods = [
  'readerCanTakeInput', 'refreshReaderInput', 'shouldShowAppLockOverlay', 'workspacePrivacyChanged', 'onPageHide',
  'readerPhysicalKey', 'readerMouseWheel', 'readerMouseButton', 'goReaderLeftSide', 'goReaderRightSide',
  'goReaderPrevious', 'goReaderNext', 'seekReaderPage', 'activateReaderPageIndex', 'canShiftNativeReaderForward',
  'toggleReaderBoolean', 'toggleReaderVolumePage', 'toggleReaderReverseVolumePage', 'toggleReaderOverlayMenu',
  'toggleReaderSettingsPanel', 'toggleReaderFullscreenSetting', 'handleReaderVirtualPageImageReady',
  'handleReaderVirtualPageImageError', 'toggleReaderAutoTransfer', 'startReaderAutoTransfer', 'stopReaderAutoTransfer',
  'pauseReaderAutoTransfer', 'setReaderAutoTransferSeconds', 'readerAutoPageReady', 'readerAutoPartnerPage',
  'readerBookId', 'nextReaderBook'
].map(method).join('\n');
const input = read('reader/ReaderInput').replace(/^import .*$/gm, '').replace('export class', 'class');
const constants = read('constants/AppConstants').split('\n').filter(s => s.startsWith('export const READER_KEY_'))
  .join('\n').replaceAll('export ', '');
const layout = read('reader/ReaderLayout').replace(/^export /gm, '');
const script = stripTypeScriptTypes([constants, input, layout, '(class Page {', fields, methods, '})'].join('\n'));

function fixture() {
  const intervals = new Map(), keys = new Map(), values = new Map(), images = new Map(), notices = [], books = [];
  let serial = 0, now = 5000;
  const KeyCode = new Proxy({}, { get: (_, key) => key });
  const inputConsumer = {
    on(_, spec, handler) { keys.set(spec.key, handler); },
    off(_, handler) {
      for (const [key, fn] of keys) if (fn === handler) keys.delete(key);
    }
  };
  const Page = vm.runInNewContext(script, {
    KeyCode, inputConsumer, Date: { now: () => now }, KeyType: { Down: 1 }, MouseAction: { Release: 2 },
    MouseButton: { Forward: 'Forward', Back: 'Back', Middle: 'Middle', Right: 'Right' }, AxisAction: { UPDATE: 3 },
    clampNumber: (n, low, high) => Math.max(low, Math.min(n, high)),
    setInterval(fn, ms) { intervals.set(++serial, { fn, ms }); return serial; },
    clearInterval(id) { intervals.delete(id); },
    DOWNLOAD_STATUS_DONE: 'done', downloadRuntime: { readingOrder: ['e-1', 'e-3'] }
  });
  const downloaded = [1, 2, 3].map(gid => ({ gid, site: 'e', title: 'Book ' + gid, status: 'done' }));
  const image = pageIndex => {
    const entry = { page: { pageIndex, pageLabel: String(pageIndex + 1), pageUrl: 'page/' + pageIndex },
      displayUrl: 'image/' + pageIndex };
    images.set(pageIndex, entry);
    return entry;
  };
  image(0);
  const page = Object.assign(new Page(), {
    isReady: true, updatePopupPageVisible: true, nativeViewMode: 'reader', siteMode: 'e', nativeDetail: downloaded[0],
    readerReadingFullscreen: true, readerVolumePage: true, readerReverseVolumePage: false,
    readerSettingsVisible: false, readerMenuVisible: true, readerPageSheet: false, readerActiveBook: 'e-1',
    readerAutoTransferTimerId: -1, readerAutoTransferSeconds: 2, readerAutoTransferring: false, readerWheelTime: 0,
    readerLayout: { continuous: false, dual: false }, readerDirection: '0', readerSeekSignal: 0,
    nativeReaderPage: images.get(0).page, readerDisplayImageUrl: images.get(0).displayUrl,
    readerFirstSpreadPage: -1, readerLastSpreadPage: -1, readerPageSourceGeneration: 1,
    readerPageRetrySkipKeys: new Set(), readerPageCache: new Map(), readerPreviewForAbsolutePosition() {},
    readerSwiperIndexForPageIndex: i => i, scheduleReaderPreloadWindow() {}, showReaderTopInfo() {},
    resetMangaPage() {}, queueMangaTranslation() {},
    readerPreloader: {
      ready: i => images.get(i),
      invalidate(i, url) { if (images.get(i)?.displayUrl === url) images.delete(i); }
    },
    readerPageDataSource: {
      totalCount: () => 6,
      adjacentPage: (i, next) => next ? i + 1 : i - 1
    },
    readerTotalPageCount: () => 6, editReaderPage: i => notices.push(i), animateReaderControls: fn => fn(),
    writeValue: (key, value) => values.set(key, value), hideReaderTopInfo() {}, refreshReaderClockText() {},
    applyReaderWindowState() {}, flushReaderLayout() {}, refreshHandoff() {}, applyPendingDownloadRouteEvent() {},
    consumeWorkspaceAction() {}, toast: msg => notices.push(msg), downloadItemsSource: () => downloaded,
    persistCurrentReaderProgress() {},
    async loadOfflineReader(book) {
      books.push(book.gid);
      this.nativeDetail = book;
      this.readerActiveBook = this.readerBookId();
      this.activateReaderPageIndex(0);
    }
  });
  page.refreshReaderInput();
  const physical = (name, type = 1) => page.readerPhysicalKey({ keyCode: 'KEYCODE_' + name, type });
  const mouse = button => {
    let handled = false;
    page.readerMouseButton({ button, action: 2, stopPropagation: () => { handled = true; } });
    return handled;
  };
  const wheel = delta => page.readerMouseWheel({ action: 3, getVerticalAxisValue: () => delta,
    getHorizontalAxisValue: () => 0 });
  const timer = () => intervals.get(page.readerAutoTransferTimerId);
  const ready = i => page.handleReaderVirtualPageImageReady({ pageIndex: i, generation: 1 }, image(i).displayUrl);
  return { page, timer, keys, inputConsumer, image, ready, notices, values, intervals, books, physical, mouse, wheel,
    wait(ms) { now += ms; }, current: () => page.nativeReaderPage.pageIndex };
}

test('editing a page number keeps the cursor and page keys out of reader navigation', () => {
  const { page, current, physical } = fixture();
  page.readerJumpFocused = true;
  for (const key of ['DPAD_RIGHT', 'DPAD_LEFT', 'PAGE_DOWN', 'MOVE_END', 'SPACE']) {
    assert.equal(physical(key), false);
    assert.equal(current(), 0);
  }
  page.readerJumpFocused = false;
  assert.equal(physical('PAGE_DOWN'), true);
  assert.equal(current(), 1);
});

test('volume paging restores after closing settings through fullscreen and reverses immediately', () => {
  const { page, keys, current } = fixture();
  page.toggleReaderSettingsPanel();
  assert.equal(keys.size, 0);
  page.toggleReaderVolumePage();
  page.toggleReaderVolumePage();
  page.toggleReaderFullscreenSetting();
  assert.equal(page.readerSettingsVisible, false);
  assert.equal(keys.size, 2);
  keys.get('KEYCODE_VOLUME_DOWN')();
  keys.get('KEYCODE_VOLUME_DOWN')();
  assert.equal(current(), 1);
  keys.get('KEYCODE_VOLUME_UP')();
  assert.equal(current(), 0);
  page.toggleReaderSettingsPanel();
  page.toggleReaderReverseVolumePage();
  page.toggleReaderSettingsPanel();
  keys.get('KEYCODE_VOLUME_UP')();
  assert.equal(current(), 1);
  page.toggleReaderVolumePage();
  assert.equal(keys.size, 0);
});

test('unsupported volume subscription removes the first listener and clears the unusable switch', () => {
  const { page, inputConsumer, keys, notices, values } = fixture();
  page.toggleReaderVolumePage();
  const subscribe = inputConsumer.on;
  inputConsumer.on = (event, config, handler) => {
    if (config.key === 'KEYCODE_VOLUME_DOWN') throw Error('unsupported');
    subscribe(event, config, handler);
  };
  page.toggleReaderVolumePage();
  assert.equal(page.readerVolumePage, false);
  assert.equal([...values.values()][0], false);
  assert.equal(keys.size, 0);
  assert.deepEqual(notices, ['设备暂不支持音量键翻页']);
});

test('keyboard, gamepad and mouse route only actionable commands and honor right-to-left direction', () => {
  const { page, physical, current, wheel, mouse, wait, notices } = fixture();
  for (const key of ['PAGE_DOWN', 'BUTTON_R1', 'BUTTON_R2', 'SPACE']) assert.equal(physical(key), true);
  assert.equal(current(), 4);
  for (const key of ['PAGE_UP', 'BUTTON_L1', 'BUTTON_L2']) assert.equal(physical(key), true);
  assert.equal(current(), 1);
  page.readerDirection = '1';
  physical('DPAD_LEFT');
  assert.equal(current(), 2);
  physical('DPAD_RIGHT');
  assert.equal(current(), 1);
  physical('MOVE_END');
  assert.equal(current(), 5);
  physical('MOVE_HOME');
  assert.equal(current(), 0);
  assert.equal(physical('PAGE_DOWN', 2), false);
  assert.equal(physical('UNKNOWN'), false);
  wheel(1);
  wheel(1);
  assert.equal(current(), 1);
  wait(300);
  wheel(-1);
  assert.equal(current(), 0);
  page.readerLayout.continuous = true;
  wait(300);
  wheel(1);
  assert.equal(current(), 0);
  assert.equal(mouse('Forward'), true);
  assert.equal(mouse('Right'), true);
  assert.deepEqual(notices, [1]);
  assert.equal(mouse('Back'), true);
  assert.equal(current(), 0);
  assert.equal(physical('BUTTON_A'), true);
  assert.equal(page.readerMenuVisible, false);
  assert.equal(mouse('Middle'), true);
  assert.equal(page.readerMenuVisible, true);
  page.readerReadingFullscreen = false;
  assert.equal(physical('ENTER'), false);
  assert.equal(physical('BUTTON_A'), false);
  assert.equal(mouse('Middle'), false);
});

for (const blocked of ['hidden', 'locked', 'settings', 'page sheet']) {
  test(blocked + ' suspends timers, volume, keyboard, controller, mouse and stale callbacks', () => {
    const { page, keys, intervals, current, timer, physical, wheel, mouse } = fixture();
    page.toggleReaderAutoTransfer();
    const stale = timer();
    const volume = keys.get('KEYCODE_VOLUME_DOWN');
    if (blocked === 'hidden') page.onPageHide();
    if (blocked === 'locked') {
      page.appLockEnabled = page.appLockForegroundRequired = true;
      page.workspacePrivacyChanged();
    }
    if (blocked === 'settings') page.toggleReaderSettingsPanel();
    if (blocked === 'page sheet') { page.readerPageSheet = true; page.refreshReaderInput(); }
    assert.equal(keys.size, 0);
    assert.equal(intervals.size, 0);
    assert.equal(page.readerAutoTransferring, true);
    volume();
    stale.fn();
    assert.equal(physical('PAGE_DOWN'), false);
    assert.equal(physical('BUTTON_R1'), false);
    assert.equal(mouse('Forward'), false);
    wheel(1);
    assert.equal(current(), 0);
    page.updatePopupPageVisible = true;
    page.appLockForegroundRequired = page.readerSettingsVisible = page.readerPageSheet = false;
    page.refreshReaderInput();
    assert.equal(keys.size, 2);
    assert.equal(intervals.size, 1);
    stale.fn();
    assert.equal(current(), 0);
    timer().fn();
    assert.equal(current(), 1);
  });
}

test('enabling auto while setting its speed waits for dismissal, then arms one full interval', () => {
  const { page, timer, intervals, current } = fixture();
  page.toggleReaderSettingsPanel();
  page.toggleReaderAutoTransfer();
  page.setReaderAutoTransferSeconds(5);
  assert.equal(intervals.size, 0);
  assert.equal(page.readerAutoTransferring, true);
  page.toggleReaderSettingsPanel();
  assert.equal(timer().ms, 5000);
  const stale = timer();
  page.setReaderAutoTransferSeconds(1);
  assert.equal(timer().ms, 1000);
  assert.equal(intervals.size, 1);
  stale.fn();
  assert.equal(current(), 0);
  page.toggleReaderAutoTransfer();
  assert.equal(intervals.size, 0);
  assert.equal(page.readerAutoTransferring, false);
});

test('slow pages, failed images and a pending spread partner cannot be skipped by the timer', () => {
  const { page, ready, timer, current } = fixture();
  page.startReaderAutoTransfer();
  timer().fn();
  const blocked = timer();
  blocked.fn();
  assert.equal(current(), 1);
  ready(3);
  assert.equal(timer(), blocked);
  ready(1);
  assert.notEqual(timer(), blocked);
  blocked.fn();
  page.readerLayout.dual = true;
  page.readerFirstSpreadPage = 1;
  page.readerLastSpreadPage = 2;
  timer().fn();
  assert.equal(current(), 1);
  const waiting = timer();
  ready(2);
  assert.notEqual(timer(), waiting);
  page.handleReaderVirtualPageImageError({ pageIndex: 2, generation: 1 }, 'image/2');
  timer().fn();
  assert.equal(current(), 1);
  ready(2);
  page.readerCurrentError = 'error';
  timer().fn();
  assert.equal(current(), 1);
  ready(1);
  page.readerPageDataSource.adjacentPage = () => 3;
  timer().fn();
  assert.equal(current(), 3);
});

test('offline auto-next respects shelf order, blocks re-entry and stops at the end', async () => {
  const { page, books, ready, timer, intervals, current, notices } = fixture();
  page.offlineReaderActive = page.readerAutoNextBook = true;
  page.seekReaderPage(5);
  page.startReaderAutoTransfer();
  timer().fn();
  assert.deepEqual(books, []);
  ready(5);
  page.toggleReaderSettingsPanel();
  await page.nextReaderBook();
  assert.deepEqual(books, []);
  page.toggleReaderSettingsPanel();
  timer().fn();
  await page.nextReaderBook();
  assert.deepEqual(books, [3]);
  assert.equal(current(), 0);
  assert.equal(intervals.size, 1);
  page.seekReaderPage(5);
  timer().fn();
  assert.equal(intervals.size, 0);
  assert.equal(page.readerAutoTransferring, false);
  assert.equal(notices.at(-1), '已经读到列表末尾');
});
