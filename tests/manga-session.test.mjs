import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = path => readFileSync(new URL('../entry/src/main/ets/' + path, import.meta.url), 'utf8');
const moduleSource = name => read('reader/translation/' + name + '.ets')
  .replace(/^import [^;]+;/gm, '').replace(/^export /gm, '');
const { MANGA_MODELS, mangaModelPath } = vm.runInNewContext(stripTypeScriptTypes(
  moduleSource('MangaModel') + '\n;({ MANGA_MODELS, mangaModelPath })'));
const index = read('pages/Index.ets');
const manager = read('reader/translation/MangaModelManager.ets');
const methods = (source, names) => names.map(name => {
  const start = source.search(new RegExp('\\n  (?:private )?(?:async )?' + name + '\\('));
  assert.notEqual(start, -1, 'missing ' + name);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}).join('\n');

// Exercise both ArkUI components' real handlers. The picker, persistent
// selection, OS download service and native inference are supplied by the host.
const script = new vm.Script(stripTypeScriptTypes(`
  ${moduleSource('MangaSession')}
  ${manager.match(/enum ModelAction \{[^}]+\}/)[0]}
  class Manager {
    ${methods(manager, ['refresh', 'downloadChanged', 'apply', 'toast', 'aboutToDisappear', 'requestModel',
      'showLicense', 'closeLicense', 'proceed', 'confirmMobileData'])}
  }
  class Reader {
    mangaJobs = new MangaQueue();
    manga = new MangaSession();
    mangaPartner = new MangaSession();
    ${methods(index, [
      'fineActionLabel', 'requestFineTranslation', 'toggleReaderFine',
      'readerFineUpdated', 'readerOfflineSelected', 'readerOfflinePages',
      'mangaButtonLabel', 'toggleMangaTranslation', 'refreshMangaModel', 'promptMangaModel', 'resetMangaPage', 'syncMangaModel',
      'queueMangaTranslation', 'prepareFineNeighbours', 'validMangaSource', 'translateMangaAhead', 'translateVisiblePages', 'onModelDownloadChange', 'onPageHide', 'restoreMangaStrip',
      'promptClearManga', 'clearMangaPage', 'onMangaCacheCleared',
      'handleReaderVirtualPageImageReady', 'activateReaderPageIndex', 'readerAutoPartnerPage', 'readerCanTakeInput',
      'readerAutoPageReady', 'pauseReaderAutoTransfer', 'stopReaderAutoTransfer', 'startReaderAutoTransfer'
    ])}
  }
  ({ Reader, Manager, ModelAction })
`, { mode: 'transform' }));
const uri = 'file://docs/storage/Download/01.png';
const region = (text, x = 0.1) => ({ text, x, y: 0.1, width: 0.2, height: 0.1 });
const tick = () => new Promise(resolve => setImmediate(resolve));
const noop = () => {};

function fixture(initial = 'hunyuan') {
  const context = { filesDir: '/private', resourceManager: { getRawFileContent: async name => name } };
  let serial = 0;
  const state = {
    pending: new Map(), images: new Map([[4, uri]]), ocr: [region('Good morning')], answers: ['早上好'], supported: true,
    selected: initial, installed: new Set(initial ? [initial] : []), download: { active: false },
    read: [], calls: [], history: [], partial: new Set(), toasts: [], timers: new Map(), queue: new Map(), downloads: [], cancelled: 0,
    dialogs: [], switches: [], keys: new Map(), saved: new Map(), fine: false, fineShown: true, fineEvents: []
  };
  const { Reader, Manager, ModelAction } = script.runInNewContext({
    prefetchFinePage: (page, uri, dir, regions, language, tone, visible) =>
      state.fineEvents.push({page,uri,dir,regions,language,tone:[...tone],visible}),
    recognizeMangaPage: async input => { state.read.push(input); return state.ocr; },
    mangaCacheRoot: dir => dir + '/manga-translations',
    fileIo: { accessSync: () => state.saved.size > 0 },
    mangaImageKey: async url => state.keys.get(url) ?? url,
    readMangaCache: async (_, key) => {
      const rows = structuredClone(state.saved.get(key) ?? []);
      await state.readGate;
      return { regions: rows, partial: state.partial.has(key) };
    },
    writeMangaCache: async (_, key, rows, current, partial) => {
      await state.writeGate;
      if (!key || !current()) return false;
      state.saved.set(key, structuredClone(rows));
      if (partial) state.partial.add(key); else state.partial.delete(key);
      return true;
    },
    removeMangaCache: async (_, key) => {
      if (state.removeFailed) return false;
      state.saved.delete(key);
      state.partial.delete(key);
      return true;
    },
    canIUse: () => state.supported,
    clampNumber: (n, min, max) => Math.max(min, Math.min(max, n)),
    MANGA_MODELS, mangaModelPath,
    hasMangaModel: (_, id) => state.installed.has(id),
    selectedMangaModel: () => state.selected,
    selectMangaModel: async (_, id) => { state.selected = id; },
    mangaDownload: {
      start: (ctx, id, wifiOnly) => state.downloads.push([ctx.filesDir, id, wifiOnly]),
      allowMobileData: (ctx, id, tid) => state.switches.push([ctx.filesDir, id, tid])
    },
    IMMERSIVE_DIALOG_MATERIAL: {}, DialogButtonDirection: { VERTICAL: 1 },
    util: { TextDecoder: { create: () => ({ decodeToString: value => value }) } },
    importMangaModel: async (_, id) => {
      if (!await state.pick) return false;
      if (!state.installed.size) state.selected = id;
      state.installed.add(id);
      return true;
    },
    removeMangaModel: async (_, id) => {
      state.installed.delete(id);
      if (state.selected === id) state.selected = '';
    },
    mangaMT: {
      translate: async (path, lines, previous) => {
        state.calls.push([path, Array.from(lines)]);
        state.history.push(Array.from(previous));
        return typeof state.answers === 'function' ? state.answers(lines) : state.answers;
      },
      completed: () => 1,
      cancel: () => state.cancelled++
    },
    setInterval: (fn, ms) => { state.timers.set(ms, fn); return ms; },
    clearInterval: id => state.timers.delete(id),
    setTimeout(fn) { state.queue.set(++serial, fn); return serial; },
    clearTimeout: id => state.queue.delete(id)
  });
  const reader = Object.assign(new Reader(), {
    nativeViewMode: 'reader', updatePopupPageVisible: true, nativeReaderPage: { pageIndex: 4 }, readerDisplayImageUrl: uri,
    readerAutoTransferSeconds: 2, readerAutoTransferTimerId: -1,
    readerPageSourceGeneration: 3, readerLayout: { dual: false }, readerPageRetrySkipKeys: new Set(),
    readerPreloader: { existing: index => state.pending.get(index) ??
      (state.images.has(index) ? Promise.resolve({ displayUrl: state.images.get(index) }) : undefined),
      ready: pageIndex => state.images.has(pageIndex) ?
      { displayUrl: state.images.get(pageIndex), page: { pageIndex, pageUrl: 'page-' + pageIndex } } : undefined },
    readerPageDataSource: { totalCount: () => 12 }, readerPageCache: new Map(),
    readerPreviewForAbsolutePosition: noop, readerSwiperIndexForPageIndex: i => i,
    showReaderTopInfo: noop, scheduleReaderPreloadWindow: noop, shouldShowAppLockOverlay: () => false,
    refreshReaderInput: noop, flushReaderLayout: noop, refreshHandoff: noop,
    abilityFilesDir: () => context.filesDir, readerModelDownload: state.download,
    fineAvailable: () => state.fine,
    currentFine: () => state.job,
    fineEnabled: () => state.fine && state.fineShown,
    fineUpdateAvailable: () => !!state.fineUpdate,
    fineBusy: () => !!state.fineBusy,
    setFineEnabled(on) { state.fineShown = on; this.readerFineUpdated(); },
    startFine: update => state.fineEvents.push(update ? 'update' : 'start'),
    openFineQueue: () => state.fineEvents.push('queue'),
    toast: text => state.toasts.push(text), readerTranslationPageVisible: false, mangaModelId: initial,
    getUIContext: () => ({ showAlertDialog: dialog => state.dialogs.push(dialog) }),
    uiAbilityContext: noop, mangaSingle: false,
    mangaStripPages: [], mangaStripFirst: -1, mangaStripLast: -1, mangaStripAttempt: '',
    mangaEnabled: false, mangaRevision: 0, mangaAttempt: '', mangaTimer: -1
  });
  Object.defineProperty(reader, 'mangaRemoval', {
    get() { return state.removal; },
    set(value) { state.removal = value; this.onMangaCacheCleared(); }
  });
  const panel = Object.assign(new Manager(), {
    context, download: state.download, busy: false,
    onChanged: () => reader.syncMangaModel(),
    getUIContext: () => ({
      getPromptAction: () => ({ showToast: ({ message }) => state.toasts.push(message) }),
      showAlertDialog: dialog => state.dialogs.push(dialog)
    })
  });
  panel.refresh();
  const flush = async () => {
    for (const [id, callback] of [...state.queue]) {
      state.queue.delete(id);
      callback();
    }
    await tick();
  };
  const imageReady = (pageIndex, url) => {
    state.images.set(pageIndex, url);
    reader.handleReaderVirtualPageImageReady({ pageIndex, generation: reader.readerPageSourceGeneration }, url);
  };
  return { state, reader, manga: reader.manga, press: () => reader.toggleMangaTranslation(true),
    manual: () => reader.toggleMangaTranslation(false),
    panel, action: ModelAction, flush, imageReady };
}

test('detail and reader share the preflight entry while pending work opens the existing task', () => {
  const { reader, state } = fixture('');
  assert.equal(reader.fineActionLabel(), '精翻');
  reader.toggleReaderFine();
  state.fineBusy = true;
  assert.equal(reader.fineActionLabel(), '精翻中');
  reader.toggleReaderFine();
  state.fineBusy = false;
  state.fine = true;
  assert.equal(reader.fineActionLabel(), '重新精翻');
  reader.requestFineTranslation();
  state.fineUpdate = true;
  assert.equal(reader.fineActionLabel(), '重新精翻');
  reader.requestFineTranslation();
  state.fineBusy = true;
  reader.toggleReaderFine();
  assert.equal(state.fineShown, false);
  reader.toggleReaderFine();
  assert.equal(state.fineShown, true);
  assert.deepEqual(state.fineEvents, ['start', 'queue', 'start', 'update']);
  assert.deepEqual(state.calls, []);
});

test('fine translation completion hides offline lettering and revealing it never clears an existing translation', async () => {
  const { reader, state, press, manual } = fixture();
  await press();
  assert.ok(reader.mangaEnabled && reader.readerOfflineSelected());
  assert.equal(reader.readerOfflinePages().length, 1);
  state.fine = true;
  reader.readerFineUpdated();
  assert.equal(reader.mangaEnabled, false);
  assert.equal(reader.readerOfflineSelected(), false);
  assert.equal(reader.readerOfflinePages().length, 0);
  assert.equal(reader.mangaButtonLabel(), '切换至离线翻译');
  await manual();
  assert.equal(state.fineShown, false);
  assert.equal(reader.readerOfflinePages()[0].regions[0].text, '早上好');
  assert.equal(state.dialogs.length, 0);
  assert.equal(state.calls.length, 1);
  reader.toggleReaderFine();
  await press();
  assert.ok(reader.mangaEnabled && !state.fineShown);
});

test('selecting fine translation cancels outstanding offline OCR or inference; missing offline model preserves fine', async () => {
  const { reader, state, manual } = fixture();
  const gate = Promise.withResolvers();
  state.answers = gate.promise;
  const work = manual();
  await tick();
  state.fine = true;
  state.fineShown = false;
  reader.toggleReaderFine();
  assert.equal(state.cancelled, 1);
  gate.resolve(['迟到的译文']);
  await work;
  assert.equal(state.saved.size, 0);
  assert.equal(reader.readerOfflinePages().length, 0);
  const missing = fixture('');
  missing.state.fine = true;
  await missing.manual();
  assert.equal(missing.state.dialogs.length, 1);
  assert.equal(missing.reader.fineEnabled(), true);
});

test('the model manager opts into mobile data once and only offers local translation after verification', async () => {
  const { reader, state, panel, action } = fixture('');
  const model = MANGA_MODELS.find(item => item.id === 'hunyuan');
  panel.requestModel(model, action.Download);
  const [dialog] = state.dialogs;
  assert.match(dialog.message, /1\.13 GB.*流量费用/);
  assert.deepEqual(Array.from(dialog.buttons, b => b.value), ['仅 Wi-Fi', '允许本次使用流量', '取消']);
  dialog.buttons[2].action();
  assert.deepEqual(state.downloads, []);
  panel.requestModel(model, action.Download);
  state.dialogs[1].buttons[1].action();
  await tick();
  state.download.active = true;
  panel.requestModel(model, action.Download);
  assert.equal(state.dialogs.length, 2);
  reader.onModelDownloadChange();
  assert.equal(reader.mangaButtonLabel(), '翻译本页');
  state.download.active = false;
  panel.requestModel(model, action.Download);
  state.dialogs[2].buttons[0].action();
  await tick();
  assert.deepEqual(state.downloads, [['/private', 'hunyuan', false], ['/private', 'hunyuan', true]]);
  state.installed.add('hunyuan');
  state.selected = 'hunyuan';
  panel.downloadChanged();
  reader.onModelDownloadChange();
  assert.equal(panel.selected, 'hunyuan');
  assert.equal(reader.mangaButtonLabel(), '翻译本页');
  assert.equal(reader.mangaEnabled, false);
  assert.equal(state.calls.length, 0);
  assert.deepEqual(state.read, []);
});

test('PLaMo asks for licence acceptance before offering a download network', async () => {
  const { state, panel, action } = fixture('');
  const model = MANGA_MODELS.find(item => item.id === 'plamo');
  for (const accept of [false, true]) {
    panel.requestModel(model, action.Download);
    await tick();
    assert.match(panel.license, /PLaMo-LICENSE.txt/);
    assert.equal(state.dialogs.length, 0);
    panel.closeLicense(accept);
    assert.equal(state.dialogs.length, Number(accept));
    assert.deepEqual(state.downloads, []);
  }
  assert.match(state.dialogs[0].message, /573 MB/);
  state.dialogs[0].buttons[0].action();
  assert.deepEqual(state.downloads, [['/private', 'plamo', true]]);
});

test('the waiting-task prompt warns about lost progress and cannot authorize a replacement task', () => {
  const { state, panel } = fixture('');
  const model = MANGA_MODELS.find(item => item.id === 'hunyuan');
  Object.assign(state.download, { active: true, modelId: model.id, waitingWifiTaskId: '81' });
  panel.confirmMobileData(model);
  const [dialog] = state.dialogs;
  assert.match(dialog.message, /1\.13 GB.*从头下载.*进度.*流量费用/);
  dialog.buttons[0].action();
  panel.confirmMobileData(model);
  state.download.waitingWifiTaskId = '82';
  state.dialogs[1].buttons[1].action();
  assert.deepEqual(state.switches, []);
  panel.confirmMobileData(model);
  state.dialogs[2].buttons[1].action();
  assert.deepEqual(state.switches, [['/private', model.id, '82']]);
  assert.deepEqual(state.downloads, []);
});

test('only a matching local page on a supported device can start recognition', async () => {
  const { reader, state, press } = fixture();
  reader.readerDisplayImageUrl = 'https://example.org/image';
  state.images.set(4, reader.readerDisplayImageUrl);
  await reader.toggleMangaTranslation(false);
  reader.readerDisplayImageUrl = uri;
  await reader.toggleMangaTranslation(false);
  state.images.set(4, uri);
  state.supported = false;
  await press();
  assert.equal(state.read.length, 0);
  assert.equal(state.calls.length, 0);
  assert.equal(state.toasts.length, 3);
});

test('duplicate lines retain their own context and turning off automatic translation keeps the result visible', async () => {
  const { reader, state, press, manga } = fixture();
  state.ocr.push(region('Good morning', 0.7), region('Hello', 0.4));
  state.answers.push('早安', '你好');
  await press();
  assert.deepEqual(state.calls, [['/private/HY-MT1.5-1.8B-Q4_K_M.gguf', ['Good morning', 'Good morning', 'Hello']]]);
  assert.deepEqual(structuredClone(manga.page.regions), [region('早上好'), region('早安', 0.7), region('你好', 0.4)]);
  assert.ok(manga.page.matches(4, 3, uri));
  assert.ok(!manga.page.matches(5, 3, uri) && !manga.page.matches(4, 4, uri) && !manga.page.matches(4, 3, uri + 'x'));
  assert.equal(reader.mangaButtonLabel(), '清除翻译结果');
  await press();
  assert.equal(manga.visible, true);
  assert.equal(reader.mangaButtonLabel(), '清除翻译结果');
  await press();
  assert.equal(manga.visible, true);
  assert.deepEqual(state.read, [uri]);
  assert.equal(state.calls.length, 1);
  assert.equal(state.timers.size, 0);
  await press();
  reader.resetMangaPage();
  assert.equal(manga.page.regions.length, 0);
  assert.equal(reader.mangaButtonLabel(), '翻译本页');
});

test('both reader controls open model settings on confirmation without changing the page or downloading', async () => {
  for (const automatic of [false, true]) {
    const { reader, state } = fixture('');
    reader.readerDisplayImageUrl = '';
    await reader.toggleMangaTranslation(automatic);
    assert.equal(reader.mangaEnabled, false);
    assert.equal(reader.mangaSingle, false);
    assert.equal(reader.readerTranslationPageVisible, false);
    assert.match(state.dialogs[0].message, /我的.*翻译服务/);
    const [cancel, open] = state.dialogs[0].buttons;
    cancel.action();
    assert.equal(reader.readerTranslationPageVisible, false);
    await reader.toggleMangaTranslation(automatic);
    state.dialogs[1].buttons[1].action();
    assert.equal(reader.readerTranslationPageVisible, true);
    assert.equal(reader.readerCanTakeInput(), false);
    assert.equal(reader.nativeReaderPage.pageIndex, 4);
    assert.deepEqual(state.read, []);
    assert.deepEqual(state.downloads, []);
    reader.readerTranslationPageVisible = false;
    reader.nativeViewMode = 'detail';
    open.action();
    assert.equal(reader.readerTranslationPageVisible, false);
  }
});

test('the floating icon asks before clearing and a return to the page restores lettering without inference', async () => {
  const { state, reader, manual, manga, flush, imageReady } = fixture();
  await manual();
  assert.ok(manga.visible);
  assert.equal(reader.mangaEnabled, false);
  await manual();
  assert.equal(state.dialogs[0].title, '清除翻译结果？');
  state.dialogs[0].buttons[0].action();
  assert.ok(state.saved.has(uri));
  assert.ok(manga.visible);
  assert.equal(state.calls.length, 1);
  reader.activateReaderPageIndex(5);
  imageReady(5, uri + '5');
  await flush();
  assert.equal(reader.mangaSingle, false);
  assert.equal(reader.mangaEnabled, false);
  assert.equal(manga.visible, false);
  assert.equal(state.calls.length, 1);
  await manual();
  assert.equal(state.calls.length, 2);
  reader.activateReaderPageIndex(4);
  await flush();
  assert.ok(manga.visible);
  assert.equal(state.calls.length, 2);
  await manual();
  state.dialogs.at(-1).buttons[1].action();
  await tick();
  await flush();
  assert.equal(manga.visible, false);
  assert.equal(reader.mangaButtonLabel(), '翻译本页');
  assert.deepEqual([...state.saved.keys()], [uri + '5']);
  assert.equal(state.calls.length, 2);
});

test('a manual request can become automatic while OCR is running without a duplicate request', async () => {
  const { state, reader, press, manual, flush, imageReady } = fixture();
  const waiting = Promise.withResolvers();
  state.ocr = waiting.promise;
  const finished = manual();
  await press();
  assert.equal(reader.mangaEnabled, true);
  waiting.resolve([region('Hello')]);
  await finished;
  await flush();
  assert.equal(state.calls.length, 1);
  reader.activateReaderPageIndex(5);
  imageReady(5, uri + '5');
  await flush();
  assert.equal(state.calls.length, 2);
  await press();
  assert.equal(reader.mangaEnabled, false);
  assert.equal(reader.manga.visible, true);
});

test('selecting a different model keeps the saved lettering and uses the chosen GGUF on new images', async () => {
  const { panel, action, state, reader, press, manga, flush } = fixture();
  state.installed.add('plamo');
  await press();
  for (const [id, file] of [['plamo', 'plamo-3-translate-0.8b-Q4_K_M.gguf'], ['hunyuan', 'HY-MT1.5-1.8B-Q4_K_M.gguf']]) {
    await panel.apply(id, action.Select);
    assert.equal(panel.selected, id);
    assert.equal(reader.mangaEnabled, false);
    assert.equal(manga.visible, true);
    assert.equal(reader.mangaButtonLabel(), '清除翻译结果');
    const page = reader.nativeReaderPage.pageIndex + 1;
    state.images.set(page, uri + page);
    reader.activateReaderPageIndex(page);
    await press();
    assert.equal(state.calls.at(-1)[0], '/private/' + file);
    assert.equal(manga.visible, true);
  }
  assert.equal(state.calls.length, 3);
  reader.activateReaderPageIndex(4);
  await flush();
  assert.ok(manga.page.matches(4, 3, uri));
  assert.equal(state.read.length, 3);
  assert.equal(state.calls.length, 3);
});

test('auto translation coalesces rapid turns, waits for the visible image and stays off when disabled', async () => {
  const { state, reader, press, manga, flush, imageReady } = fixture();
  state.images.set(5, uri + '5');
  await press();
  assert.equal(reader.mangaEnabled, true);
  reader.activateReaderPageIndex(5);
  assert.equal(state.queue.size, 1);
  reader.activateReaderPageIndex(6);
  assert.equal(state.queue.size, 0, 'the new page has no image yet');
  assert.equal(manga.visible, false);
  await flush();
  assert.deepEqual(state.read, [uri]);
  imageReady(5, uri + '5');
  assert.equal(state.queue.size, 0);
  imageReady(6, uri + '6');
  imageReady(6, uri + '6');
  assert.equal(state.queue.size, 1);
  await flush();
  assert.ok(manga.page.matches(6, 3, uri + '6'));
  imageReady(6, uri + '6');
  await flush();
  assert.deepEqual(state.read, [uri, uri + '6']);
  await press();
  assert.equal(reader.mangaEnabled, false);
  reader.activateReaderPageIndex(5);
  await flush();
  assert.deepEqual(state.read, [uri, uri + '6']);
  assert.equal(reader.mangaButtonLabel(), '翻译本页');
});

test('reopening the same image from another location restores the result without a model or OCR', async () => {
  const original = fixture();
  original.state.keys.set(uri, 'same-content');
  await original.manual();
  const { state, reader, imageReady, flush, manual, manga } = fixture('');
  const moved = 'file:///storage/other.jpg';
  state.saved = original.state.saved;
  state.keys.set(moved, 'same-content');
  state.supported = false;
  imageReady(4, moved);
  await flush();
  assert.ok(manga.visible && manga.page.matches(4, 3, moved));
  assert.equal(manga.page.regions[0].text, '早上好');
  assert.equal(manga.status, '');
  assert.deepEqual(state.read, []);
  assert.deepEqual(state.calls, []);
  await manual();
  assert.equal(state.dialogs.at(-1).title, '清除翻译结果？');
  reader.activateReaderPageIndex(5);
  state.dialogs.at(-1).buttons[1].action();
  await tick();
  assert.ok(state.saved.has('same-content'), 'a stale confirmation cannot clear an earlier page');
});

test('replacing the active image without turning the page invalidates its old clear action', async () => {
  const { state, reader, imageReady, flush, manual, manga } = fixture();
  await manual();
  await manual();
  imageReady(4, uri + '-replacement');
  state.dialogs.at(-1).buttons[1].action();
  await flush();
  assert.ok(state.saved.has(uri));
  assert.equal(manga.visible, false);
  assert.equal(reader.mangaButtonLabel(), '翻译本页');
  assert.deepEqual(state.read, [uri]);
  imageReady(4, uri);
  await flush();
  assert.ok(manga.visible && manga.page.matches(4, 3, uri));
});

test('failed deletion keeps the result visible and permits a retry', async () => {
  const { state, manual, manga } = fixture();
  await manual();
  state.removeFailed = true;
  await manual();
  state.dialogs.at(-1).buttons[1].action();
  await tick();
  assert.match(state.toasts.at(-1), /未能清除/);
  assert.ok(manga.visible && state.saved.has(uri));
  state.removeFailed = false;
  await manual();
  state.dialogs.at(-1).buttons[1].action();
  await tick();
  assert.ok(!manga.visible && !state.saved.has(uri));
});

test('bulk cleanup prevents late reads or writes from bringing results back', async () => {
  for (const pending of ['readGate', 'writeGate']) {
    const { state, reader, manga, press, flush, imageReady } = fixture();
    const gate = Promise.withResolvers();
    state[pending] = gate.promise;
    let finish;
    if (pending === 'readGate') {
      state.saved.set(uri, [region('已清除')]);
      imageReady(4, uri);
      await flush();
    } else {
      finish = press();
      await tick();
      assert.equal(state.calls.length, 1);
    }
    state.saved.clear();
    reader.mangaRemoval = { key: '' };
    gate.resolve();
    await finish;
    await flush();
    assert.equal(state.saved.size, 0);
    assert.equal(manga.visible, false);
    assert.equal(reader.mangaEnabled, false);
  }
});

test('a strip restores other visible rows without triggering OCR outside the active page', async () => {
  const { reader, manga, state, imageReady, flush, manual } = fixture();
  reader.readerLayout.continuous = true;
  reader.mangaStripFirst = 4;
  reader.mangaStripLast = 6;
  state.saved.set(uri + '5', [region('第五幅')]);
  imageReady(5, uri + '5');
  imageReady(6, uri + '6');
  await flush();
  assert.equal(manga.visible, false);
  assert.equal(reader.mangaStripPages.length, 1);
  assert.ok(reader.mangaStripPages[0].matches(5, 3, uri + '5'));
  assert.deepEqual(state.read, []);
  await manual();
  assert.deepEqual(state.read, [uri]);
  assert.equal(reader.mangaStripPages.length, 1);
  state.saved.clear();
  reader.mangaRemoval = { key: '' };
  assert.equal(reader.mangaStripPages.length, 0);
});

test('a turn during inference drains the previous slot before auto-translating only the final page', async () => {
  const { state, reader, press, manga, flush } = fixture();
  const gate = Promise.withResolvers();
  state.answers = gate.promise;
  const first = press();
  await tick();
  for (const page of [5, 6]) {
    state.images.set(page, uri + page);
    reader.activateReaderPageIndex(page);
  }
  await flush();
  assert.equal(state.calls.length, 1);
  assert.equal(state.queue.size, 0);
  assert.equal(state.cancelled, 0);
  state.answers = ['新译文'];
  gate.resolve(['原页译文']);
  await first;
  assert.equal(manga.visible, false);
  await flush();
  assert.deepEqual(state.read, [uri, uri + '6']);
  assert.equal(manga.page.regions[0].text, '新译文');
  assert.equal(state.saved.get(uri)[0].text, '原页译文');
  assert.equal(state.queue.size, 0);
  reader.activateReaderPageIndex(4);
  await flush();
  assert.equal(manga.page.regions[0].text, '原页译文');
  assert.equal(state.calls.length, 2);
});

test('a late spread partner translates once and the dialog clears only the chosen page', async () => {
  const { state, reader, press, manual, manga, flush, imageReady } = fixture();
  reader.readerLayout.dual = true;
  reader.readerFirstSpreadPage = 3;
  reader.readerLastSpreadPage = 4;
  await press();
  assert.ok(manga.page.matches(4, 3, uri));
  assert.equal(reader.mangaPartner.visible, false);
  state.answers = ['另一页'];
  imageReady(3, uri + '3');
  await flush();
  assert.ok(reader.mangaPartner.page.matches(3, 3, uri + '3'));
  assert.equal(reader.mangaPartner.page.regions[0].text, '另一页');
  assert.equal(manga.page.regions[0].text, '早上好');
  await press();
  assert.ok(manga.visible && reader.mangaPartner.visible);
  await manual();
  const buttons = state.dialogs.at(-1).buttons;
  assert.deepEqual(Array.from(buttons, button => button.value), ['取消', '清除第 5 页', '清除第 4 页']);
  buttons[2].action();
  await tick();
  assert.ok(manga.visible);
  await flush();
  assert.equal(reader.mangaPartner.visible, false);
  assert.deepEqual([...state.saved.keys()], [uri]);
  assert.deepEqual(state.read, [uri, uri + '3']);
  assert.equal(state.calls.length, 2);
});

test('dual pages run serially and a detached partner cannot publish its late translation', async () => {
  const { state, reader, press, manga } = fixture();
  reader.readerLayout.dual = true;
  reader.readerFirstSpreadPage = 4;
  reader.readerLastSpreadPage = 5;
  state.images.set(5, uri + '5');
  const first = Promise.withResolvers(), partner = Promise.withResolvers();
  state.answers = first.promise;
  const finish = press();
  await tick();
  assert.deepEqual(state.read, [uri]);
  state.answers = partner.promise;
  first.resolve(['第一页']);
  await tick();
  assert.deepEqual(state.read, [uri, uri + '5']);
  assert.equal(manga.visible, true);
  assert.equal(reader.mangaButtonLabel(), '停止翻译');
  reader.readerLayout.dual = false;
  partner.resolve(['第二页']);
  await finish;
  assert.equal(reader.mangaPartner.visible, false);
  assert.equal(manga.page.regions[0].text, '第一页');
  assert.equal(state.timers.size, 0);
});

test('optional import enables automatic inference and removing the last model restores the download prompt', async () => {
  const { reader, state, press, manual, manga, panel, action } = fixture('');
  state.pick = Promise.resolve(true);
  await panel.apply('hunyuan', action.Import);
  assert.equal(state.read.length, 0);
  await press();
  assert.deepEqual(state.calls, [['/private/HY-MT1.5-1.8B-Q4_K_M.gguf', ['Good morning']]]);
  assert.equal(manga.visible, true);
  await panel.apply('hunyuan', action.Remove);
  assert.equal(state.installed.size, 0);
  assert.equal(manga.visible, true);
  assert.equal(reader.mangaEnabled, false);
  reader.activateReaderPageIndex(5);
  await manual();
  assert.match(state.dialogs.at(-1).title, /尚未安装/);
  assert.equal(reader.mangaButtonLabel(), '翻译本页');
});

test('an import finishing after the manager disappears never launches OCR or posts a stale toast', async () => {
  const { reader, state, panel, action } = fixture('');
  const picker = Promise.withResolvers();
  state.pick = picker.promise;
  const finish = panel.apply('hunyuan', action.Import);
  assert.equal(panel.busy, true);
  reader.onPageHide();
  panel.aboutToDisappear();
  picker.resolve(true);
  await finish;
  assert.equal(reader.mangaModelId, 'hunyuan');
  assert.equal(reader.mangaEnabled, false);
  assert.deepEqual(state.read, []);
  assert.deepEqual(state.toasts, []);
});

test('cancelled OCR drains before admitting a retry and never starts inference', async () => {
  const { reader, state, manual, manga } = fixture();
  const waiting = Promise.withResolvers();
  state.ocr = waiting.promise;
  const finish = manual();
  await tick();
  assert.equal(reader.mangaButtonLabel(), '停止翻译');
  await manual();
  await manual();
  waiting.resolve([region('delayed')]);
  await finish;
  assert.equal(state.read.length, 1);
  assert.equal(state.calls.length, 0);
  assert.equal(manga.visible, false);
  assert.equal(manga.status, '');
  state.ocr = [region('retry')];
  await manual();
  assert.equal(manga.visible, true);
});

test('only page turns may save late results, and no stale result reaches the visible slot', async () => {
  for (const action of ['cancel', 'background', 'page', 'generation', 'file', 'exit']) {
    const { state, reader, press, manga } = fixture();
    const waiting = Promise.withResolvers();
    state.answers = waiting.promise;
    const finish = press();
    await tick();
    state.timers.get(500)();
    assert.match(manga.status, /1\/1/);
    if (action === 'cancel') await press();
    if (action === 'background') reader.onPageHide();
    if (action === 'page') reader.nativeReaderPage.pageIndex++;
    if (action === 'generation') reader.readerPageSourceGeneration++;
    if (action === 'file') state.images.set(4, uri + '2');
    if (action === 'exit') reader.nativeViewMode = 'detail';
    waiting.resolve(['再见']);
    await finish;
    assert.equal(state.cancelled, ['cancel', 'background'].includes(action) ? 1 : 0);
    assert.equal(state.saved.has(uri), action === 'page');
    assert.equal(state.timers.size, 0);
    assert.equal(manga.visible, false);
    assert.deepEqual(state.toasts, []);
  }
});

test('auto paging stops before the download prompt opens and cannot interrupt active inference', async () => {
  const { reader, state, press } = fixture();
  reader.startReaderAutoTransfer();
  state.selected = '';
  await press();
  assert.equal(reader.readerAutoTransferring, false);
  assert.equal(state.timers.size, 0);
  state.dialogs[0].buttons[0].action();
  state.selected = 'hunyuan';
  const waiting = Promise.withResolvers();
  state.answers = waiting.promise;
  const finished = press();
  await tick();
  reader.startReaderAutoTransfer();
  reader.canShiftNativeReaderForward = () => true;
  reader.goReaderNext = () => assert.fail('page turned during inference');
  state.timers.get(2000)();
  waiting.resolve(['你好']);
  await finished;
  assert.equal(reader.manga.visible, true);
});

test('empty, mismatched and failed translations preserve the original and protect sensitive errors', async () => {
  for (const answers of [[], [''], ['English'], ['译文<｜hy_User｜>'], ['你好<|im_end|>'],
    ['你好<|plamo:op|>'], ['一样'.repeat(6)], undefined]) {
    const { state, press, manga } = fixture();
    state.answers = answers ?? { then(_ok, reject) { reject(new Error('private source')); } };
    await press();
    assert.equal(manga.visible, false);
    assert.equal(state.toasts.length, 1);
    assert.doesNotMatch(state.toasts[0], /private/);
    assert.equal(state.timers.size, 0);
  }
});

test('long text and dense pages use ordered batches, then retry only incomplete balloons', async () => {
  const { state, press, manga, reader, flush } = fixture();
  state.ocr = [region('A'.repeat(241), 0.72), ...Array.from({ length: 35 }, (_, i) =>
    ({ ...region('line' + i, (i % 7) / 10), width: 0.08, y: Math.floor(i / 7) / 8 }))];
  state.answers = lines => lines.map(line => line === 'line3' || line === 'A' ? '' : '已译');
  await press();
  assert.deepEqual(state.calls.map(call => call[1].length), [32, 5]);
  assert.deepEqual(state.calls[0][1].slice(0, 3), ['A'.repeat(240), 'A', 'line0']);
  assert.deepEqual(state.history[1], ['line28', 'line29']);
  assert.equal(manga.page.regions.length, 34);
  assert.equal(manga.page.regions[0].text, '已译');
  assert.match(state.toasts[0], /2 处保留原文/);
  assert.ok(state.partial.has(uri));
  await press();
  reader.activateReaderPageIndex(5);
  reader.activateReaderPageIndex(4);
  await flush();
  assert.equal(manga.page.partial, true);
  assert.equal(state.calls.length, 2);
  state.answers = lines => lines.length === 2 ? ['第一个', '气泡'] : ['补译'];
  await reader.toggleMangaTranslation(false);
  state.dialogs.at(-1).buttons.find(b => b.value === '补译缺失部分').action();
  await tick();
  assert.deepEqual(state.calls[2][1], ['A'.repeat(240), 'A']);
  assert.deepEqual(state.calls[3][1], ['line3']);
  assert.deepEqual(state.history[3], ['line1', 'line2']);
  assert.equal(manga.page.regions.length, 36);
  assert.equal(manga.page.regions[0].text, '第一个气泡');
  assert.equal(manga.page.regions[4].text, '补译');
  assert.equal(manga.page.partial, false);
  assert.equal(state.partial.has(uri), false);
});

test('turning during manual OCR preserves the task even if the earlier preload gets evicted', async () => {
  const { state, reader, manual, manga, flush, imageReady } = fixture();
  const gate = Promise.withResolvers();
  state.ocr = gate.promise;
  const finish = manual();
  await tick();
  reader.activateReaderPageIndex(5);
  imageReady(5, uri + '5');
  state.images.delete(4);
  await flush();
  assert.equal(manga.visible, false);
  assert.equal(reader.mangaWorkerBusy, true);
  gate.resolve([region('Good morning')]);
  await finish;
  assert.equal(state.saved.get(uri)[0].text, '早上好');
  assert.equal(reader.mangaWorkerBusy, false);
  assert.equal(state.cancelled, 0);
  assert.equal(manga.visible, false);
  reader.activateReaderPageIndex(4);
  imageReady(4, uri);
  await flush();
  assert.ok(manga.visible);
  assert.equal(state.calls.length, 1);
});

test('a return during manual inference reattaches before a cache even exists', async () => {
  const { state, reader, manual, manga, flush } = fixture();
  const gate = Promise.withResolvers();
  state.answers = gate.promise;
  const finish = manual();
  await tick();
  reader.activateReaderPageIndex(5);
  reader.activateReaderPageIndex(4);
  await flush();
  assert.equal(reader.mangaButtonLabel(), '停止翻译');
  gate.resolve(['回来啦']);
  await finish;
  await tick();
  assert.equal(manga.page.regions[0].text, '回来啦');
  assert.equal(state.cancelled, 0);
  assert.equal(state.calls.length, 1);
});

test('visible cache hits bypass the worker while an accepted auto page remains queued', async () => {
  const { state, reader, press, manga, flush } = fixture();
  const gate = Promise.withResolvers();
  state.answers = gate.promise;
  const first = press();
  await tick();
  state.saved.set(uri + '6', [region('现成译文')]);
  for (const n of [5, 6]) {
    state.images.set(n, uri + n);
    reader.activateReaderPageIndex(n);
    await flush();
  }
  assert.equal(manga.page.regions[0].text, '现成译文');
  gate.resolve(['完成']);
  await first;
  await tick();
  assert.equal(state.saved.get(uri)[0].text, '完成');
  assert.deepEqual(state.read, [uri, uri + '5']);
  assert.equal(manga.page.regions[0].text, '现成译文');
  assert.deepEqual(state.history, [[], ['Good morning']]);
});

test('auto mode looks ahead two local pages, passes the preceding dialogue and reuses prefetched pages', async () => {
  const { state, reader, press, manga, flush } = fixture();
  state.ocr = [region('Hello'), region('Who?', 0.2), region('Me.', 0.4)];
  state.answers = ['你好', '谁', '我'];
  for (const i of [5, 6, 7]) state.images.set(i, uri + i);
  await press();
  assert.deepEqual(state.read, [uri]);
  state.ocr = [region('Again?')];
  state.answers = ['又是你'];
  await flush();
  assert.deepEqual(state.read, [uri, uri + '5', uri + '6']);
  assert.deepEqual(state.history, [[], ['Who?', 'Me.'], ['Again?']]);
  assert.equal(manga.page.regions[0].text, '你好');
  reader.activateReaderPageIndex(5);
  await flush();
  assert.equal(manga.page.regions[0].text, '又是你');
  await press();
  await flush();
  assert.equal(state.calls.length, 3);
  reader.activateReaderPageIndex(7);
  await press();
  assert.deepEqual(state.history.at(-1), []);
});

test('a turn into an active pretranslation reuses it, hard stop prevents publication', async () => {
  const { state, reader, press, manga, flush } = fixture();
  state.images.set(5, uri + '5');
  await press();
  const gate = Promise.withResolvers();
  state.answers = gate.promise;
  await flush();
  reader.activateReaderPageIndex(5);
  await flush();
  assert.equal(state.calls.length, 2);
  assert.equal(state.cancelled, 0);
  await press();
  assert.equal(state.cancelled, 1);
  gate.resolve(['已停止']);
  await tick();
  assert.equal(manga.visible, false);
  assert.equal(state.saved.has(uri + '5'), false);
  assert.equal(reader.mangaWorkerBusy, false);
});

test('the current page wins over queued auto work, and a long swipe retains only the most recent spread', async () => {
  const { state, reader, press, flush, manga } = fixture();
  const first = Promise.withResolvers();
  state.answers = first.promise;
  const done = press();
  await tick();
  for (const index of [5, 6, 7, 8]) {
    state.images.set(index, uri + index);
    reader.activateReaderPageIndex(index);
    await flush();
  }
  assert.deepEqual(state.read, [uri]);
  state.answers = ['新页面'];
  first.resolve(['旧页面']);
  await done;
  await tick();
  assert.deepEqual(state.read, [uri, uri + '8', uri + '6', uri + '7']);
  assert.equal(manga.page.index, 8);
  assert.equal(state.cancelled, 0);
  assert.equal(reader.mangaWorkerBusy, false);
});

test('manual spread requests both pages in reading order even if the reader moves away', async () => {
  const { state, reader, manual, flush, manga } = fixture();
  reader.readerLayout.dual = true;
  reader.readerFirstSpreadPage = 3;
  reader.readerLastSpreadPage = 4;
  state.images.set(3, uri + '3');
  const gate = Promise.withResolvers();
  state.answers = gate.promise;
  const done = manual();
  await tick();
  assert.deepEqual(state.read, [uri + '3']);
  reader.activateReaderPageIndex(6);
  await flush();
  state.answers = ['第四页'];
  gate.resolve(['第三页']);
  await done;
  assert.equal(state.saved.get(uri + '3')[0].text, '第三页');
  assert.equal(state.saved.get(uri)[0].text, '第四页');
  assert.deepEqual(state.history, [[], ['Good morning']]);
  assert.equal(manga.visible, false);
  assert.equal(reader.mangaPartner.visible, false);
  assert.equal(reader.mangaWorkerBusy, false);
});

test('a pending image preload can finish after the current translation, but never crosses a turn', async () => {
  for (const turn of [false, true]) {
    const { state, reader, press, flush } = fixture();
    const gate = Promise.withResolvers();
    state.pending.set(5, gate.promise);
    await press();
    await flush();
    if (turn) reader.activateReaderPageIndex(8);
    state.images.set(5, uri + '5');
    gate.resolve({ displayUrl: uri + '5' });
    await tick();
    assert.deepEqual(state.read, turn ? [uri] : [uri, uri + '5']);
  }
});

test('a partial retry keeps previously translated regions when OCR misses or shifts them', async () => {
  const { state, press, manga } = fixture();
  state.saved.set(uri, [region('旧译'), region('原样', 0.4)]);
  state.partial.add(uri);
  state.ocr = [region('old', 0.401), region('missing', 0.7)];
  state.answers = ['补全'];
  await press();
  assert.deepEqual(state.calls[0][1], ['missing']);
  assert.deepEqual(state.history[0], ['old']);
  assert.equal(manga.page.partial, true);
  assert.deepEqual(state.saved.get(uri).map(row => row.text).sort(), ['原样', '旧译', '补全'].sort());
});

test('a stopped queue releases waiting pages without starting them or interrupting other jobs', async () => {
  const { state, reader, press, flush } = fixture();
  const gate = Promise.withResolvers();
  state.answers = gate.promise;
  const work = press();
  await tick();
  state.images.set(5, uri + '5');
  reader.activateReaderPageIndex(5);
  await flush();
  await press();
  gate.resolve(['停止']);
  await work;
  await flush();
  assert.deepEqual(state.read, [uri]);
  assert.equal(state.saved.size, 0);
  assert.equal(state.cancelled, 1);
  assert.equal(reader.mangaWorkerBusy, false);
});

test('oversized skipped text cannot break the next page through the native context argument', async () => {
  const { state, reader, press, flush } = fixture();
  state.ocr.push(region('長'.repeat(4200), 0.6));
  await press();
  state.ocr = [region('More')];
  state.images.set(5, uri + '5');
  reader.activateReaderPageIndex(5);
  await flush();
  assert.deepEqual(state.history[1], ['Good morning']);
});

test('a later native error saves only whole balloons, including at a split across two batches', async () => {
  const { state, manual, manga } = fixture();
  state.ocr = Array.from({ length: 31 }, (_, i) => ({
    ...region('line' + i, i % 7 / 10), width: 0.08, y: Math.floor(i / 7) / 8
  }));
  state.ocr.push(region('A'.repeat(241), 0.75));
  state.answers = lines => {
    if (lines.length < 32) throw new Error('private source');
    return lines.map(() => '完成');
  };
  await manual();
  assert.equal(state.saved.get(uri).length, 31);
  assert.equal(manga.page.partial, true);
  assert.ok(state.partial.has(uri));
  assert.match(state.toasts.at(-1), /1 处保留原文/);
  assert.equal(state.timers.size, 0);
});

test('if the failed box is absent on retry, a cached partial page stays retryable', async () => {
  const { state, press, manga } = fixture();
  state.saved.set(uri, [region('已翻译')]);
  state.partial.add(uri);
  await press();
  assert.equal(manga.page.partial, true);
  assert.equal(state.calls.length, 0);
  assert.ok(state.partial.has(uri));
});

test('one window stopping its queued job never cancels the other window’s inference', async () => {
  const { reader, state, manual } = fixture();
  const gate = Promise.withResolvers();
  state.answers = gate.promise;
  const current = manual();
  await tick();
  const second = new reader.mangaJobs.constructor();
  const page = new reader.manga.page.constructor(0, 1, uri + '-other');
  const waiting = second.request(page, '/private/model', '/private', true, () => true);
  await tick();
  second.reset(false);
  await waiting;
  assert.equal(state.cancelled, 0);
  assert.deepEqual(state.read, [uri]);
  gate.resolve(['完成']);
  await current;
  assert.deepEqual([...state.saved.keys()], [uri]);
  assert.equal(second.busy(), false);
});

function fineReader() {
  const f = fixture();
  const {reader,state} = f;
  state.fine = true;
  state.job = { id:'job-1', enabled:true, record:{language:'日语'},
    sheets:Array.from({length:12}, (_,index) => ({regions:[region('第'+index+'页')]})) };
  for (let i=0;i<12;i++) state.images.set(i,'file:///page-'+i);
  reader.readerDisplayImageUrl = state.images.get(4);
  reader.nativeDetail = {language:'Japanese'};
  Object.assign(reader.readerLayout, {brightness:7,contrast:-12,exposure:13});
  return f;
}

test('fine lettering joins only reader file jobs in physical reading order and skips offline restoration', async () => {
  const {reader,state,flush} = fineReader();
  state.saved.set(state.images.get(4),[region('offline')]);
  reader.readerDirection='1';
  reader.queueMangaTranslation();
  reader.queueMangaTranslation();
  reader.readerFineUpdated();
  assert.equal(state.queue.size,1);
  await flush();
  assert.deepEqual(state.fineEvents.map(r=>r.page),['job-1/3/5','job-1/3/6','job-1/3/3']);
  const row=state.fineEvents[0];
  assert.equal(row.uri,'file:///page-5');
  assert.equal(row.dir,'/private');
  assert.equal(row.language,'Japanese');
  assert.equal(row.regions,state.job.sheets[5].regions);
  assert.deepEqual(row.tone,[7,-12,13]);
  assert.ok(row.visible());
  assert.equal(reader.manga.visible,false);
  assert.deepEqual(state.read,[]);
  assert.deepEqual(state.calls,[]);
  state.fineEvents.length=0;
  reader.activateReaderPageIndex(3);
  await flush();
  assert.deepEqual(state.fineEvents.map(r=>r.page),['job-1/3/2','job-1/3/1','job-1/3/4']);
  reader.activateReaderPageIndex(11);
  await flush();
  assert.equal(row.visible(),false);
  assert.equal(state.fineEvents.at(-1).page,'job-1/3/10');
});

test('fine prefetch starts beyond visible spreads or strips and skips untranslated, missing or remote pages', async () => {
  const {reader,state,flush} = fineReader();
  reader.readerLayout.dual=true;
  reader.readerFirstSpreadPage=4;
  reader.readerLastSpreadPage=5;
  reader.queueMangaTranslation();
  await flush();
  assert.deepEqual(state.fineEvents.map(r=>r.page),['job-1/3/6','job-1/3/7','job-1/3/3']);
  state.fineEvents.length=0;
  reader.activateReaderPageIndex(2);
  reader.readerFirstSpreadPage=2;
  reader.readerLastSpreadPage=3;
  await flush();
  assert.deepEqual(state.fineEvents.map(r=>r.page),['job-1/3/1','job-1/3/0','job-1/3/4']);
  state.fineEvents.length=0;
  reader.readerLayout.dual=false;
  reader.readerLayout.continuous=true;
  reader.mangaStripFirst=3;
  reader.mangaStripLast=6;
  reader.activateReaderPageIndex(4);
  await flush();
  assert.deepEqual(state.fineEvents.map(r=>r.page),['job-1/3/7','job-1/3/8','job-1/3/2']);
  state.fineEvents.length=0;
  state.images.delete(7);
  state.images.set(8,'https://example.test/network.jpg');
  state.job.sheets[2].regions=[];
  reader.queueMangaTranslation();
  await flush();
  assert.deepEqual(state.fineEvents,[]);
});

test('late preloads cannot start after a jump and prefetch callbacks expire with page or job changes', async () => {
  const {reader,state,flush} = fineReader();
  const pending=Promise.withResolvers();
  state.pending.set(5,pending.promise);
  reader.queueMangaTranslation();
  await flush();
  assert.deepEqual(state.fineEvents.map(r=>r.page), ['job-1/3/6','job-1/3/3']);
  const live=state.fineEvents[0].visible;
  assert.ok(live());
  reader.readerLayout.exposure=24;
  assert.ok(!live());
  reader.readerLayout.exposure=13;
  state.job.enabled=false;
  assert.ok(!live());
  state.job.enabled=true;
  state.images.set(6,'file:///other');
  assert.ok(!live());
  state.images.set(6,'file:///page-6');
  reader.readerPageSourceGeneration++;
  assert.ok(!live());
  reader.readerPageSourceGeneration--;
  reader.nativeViewMode='detail';
  assert.ok(!live());
  reader.nativeViewMode='reader';
  assert.ok(live());
  reader.activateReaderPageIndex(9);
  pending.resolve({displayUrl:state.images.get(5)});
  await tick();
  assert.ok(!live());
  assert.equal(state.fineEvents.length,2);
});
