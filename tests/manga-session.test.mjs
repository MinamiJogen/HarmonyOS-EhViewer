import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = path => readFileSync(new URL('../entry/src/main/ets/' + path, import.meta.url), 'utf8');
const session = ['MangaText', 'MangaSession'].map(name => read('reader/translation/' + name + '.ets')
  .replace(/^import .*$/gm, '').replace(/^export /gm, '')).join('\n');
const index = read('pages/Index.ets');
const methods = ['mangaButtonLabel', 'toggleMangaTranslation', 'applyMangaText', 'changeMangaModel', 'stopReaderAutoTransfer',
  'startReaderAutoTransfer', 'onPageHide', 'startMangaDownload', 'onModelDownloadChange'].map(name => {
  const start = index.search(new RegExp('\\n  (?:private )?(?:async )?' + name + '\\('));
  assert.notEqual(start, -1);
  return index.slice(start, index.indexOf('\n  }', start) + 4);
});
const script = new vm.Script(stripTypeScriptTypes(`
  ${session}
  class Reader {
    manga = new MangaSession();
    ${methods.join('\n')}
  }
  Reader
`));
const uri = 'file://docs/storage/Download/01.png';
const region = (text, x = 0.1) => ({ text, x, y: 0.1, width: 0.2, height: 0.1 });
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture() {
  const state = {
    ready: uri, ocr: [region('Good morning')], answers: ['早上好'], supported: true, installed: true,
    read: [], calls: [], toasts: [], timers: new Map(), downloads: [], cancelled: 0
  };
  const Reader = script.runInNewContext({
    recognizeMangaPage: async input => { state.read.push(input); return state.ocr; },
    canIUse: () => state.supported,
    clampNumber: (n, min, max) => Math.max(min, Math.min(max, n)),
    hasMangaModel: () => state.installed,
    mangaDownload: { start: (context, wifiOnly) => state.downloads.push([context.filesDir, wifiOnly]) },
    importMangaModel: async () => { state.installed = await state.pick; return state.installed; },
    removeMangaModel: async () => { state.installed = false; },
    mangaModelPath: root => root + '/model.gguf',
    mangaMT: {
      translate: async (path, lines) => { state.calls.push([path, Array.from(lines)]); return state.answers; },
      completed: () => 1,
      cancel: () => state.cancelled++
    },
    setInterval: (fn, ms) => { state.timers.set(ms, fn); return ms; },
    clearInterval: id => state.timers.delete(id)
  });
  const reader = Object.assign(new Reader(), {
    nativeViewMode: 'reader', appPageVisible: true, nativeReaderPage: { pageIndex: 4 }, readerDisplayImageUrl: uri,
    readerAutoTransferSeconds: 2, readerAutoTransferTimerId: -1,
    readerPageSourceGeneration: 3, readerPreloader: { ready: () => ({ displayUrl: state.ready }) },
    abilityFilesDir: () => '/private', uiAbilityContext: () => ({ filesDir: '/private' }),
    toast: text => state.toasts.push(text), mangaSheetVisible: false, readerModelReady: state.installed
  });
  return { state, reader, manga: reader.manga, press: () => reader.toggleMangaTranslation() };
}

test('the reader opts into mobile data once and only switches to automatic translation after verification', () => {
  const { reader, state } = fixture();
  reader.readerModelReady = state.installed = false;
  reader.readerModelDownload = { active: false };
  reader.readerModelMobileData = true;
  reader.startMangaDownload();
  assert.equal(reader.readerModelMobileData, false);
  reader.readerModelDownload.active = true;
  reader.startMangaDownload();
  reader.onModelDownloadChange();
  assert.equal(reader.mangaButtonLabel(), '系统翻译');
  reader.readerModelDownload.active = false;
  reader.startMangaDownload();
  assert.deepEqual(state.downloads, [['/private', false], ['/private', true]]);
  state.installed = true;
  reader.onModelDownloadChange();
  assert.equal(reader.mangaButtonLabel(), '翻译本页');
  assert.equal(state.calls.length, 0);
  assert.equal(state.toasts.length, 1);
});

test('only a matching local page on a supported device can start recognition', async () => {
  const { reader, state, press } = fixture();
  reader.readerDisplayImageUrl = state.ready = 'https://example.org/image';
  await press();
  reader.readerDisplayImageUrl = uri;
  await press();
  state.ready = uri;
  state.supported = false;
  await press();
  assert.equal(state.read.length, 0);
  assert.equal(state.calls.length, 0);
  assert.equal(state.toasts.length, 3);
});

test('duplicate lines reuse inference and hidden lettering can be restored without reloading', async () => {
  const { reader, state, press, manga } = fixture();
  state.ocr.push(region('Good morning', 0.7), region('Hello', 0.4));
  state.answers.push('你好');
  await press();
  assert.deepEqual(state.calls, [['/private/model.gguf', ['Good morning', 'Hello']]]);
  assert.deepEqual(structuredClone(manga.page.regions), [region('早上好'), region('早上好', 0.7), region('你好', 0.4)]);
  assert.ok(manga.page.matches(4, 3, uri));
  assert.ok(!manga.page.matches(5, 3, uri) && !manga.page.matches(4, 4, uri) && !manga.page.matches(4, 3, uri + 'x'));
  assert.equal(reader.mangaButtonLabel(), '查看原文');
  await press();
  assert.equal(manga.visible, false);
  assert.equal(reader.mangaButtonLabel(), '显示译文');
  await press();
  assert.equal(manga.visible, true);
  assert.deepEqual(state.read, [uri]);
  assert.equal(state.calls.length, 1);
  assert.equal(state.timers.size, 0);
  manga.reset();
  assert.equal(manga.page.regions.length, 0);
  assert.equal(reader.mangaButtonLabel(), '翻译本页');
});

test('without a model, system selection needs no import and explicit paste can typeset a whole page', async () => {
  const { reader, state, press, manga } = fixture();
  state.installed = reader.readerModelReady = false;
  state.ocr.push(region('Good evening', 0.7));
  assert.equal(reader.mangaButtonLabel(), '系统翻译');
  await press();
  assert.equal(reader.mangaSheetVisible, true);
  assert.equal(manga.visible, false);
  assert.deepEqual(state.calls, []);
  assert.deepEqual(state.read, [uri]);
  assert.match(reader.applyMangaText(manga.source, '[1] 早上好\n[1] 晚上好'), /编号/);
  assert.equal(reader.mangaSheetVisible, true);
  assert.equal(manga.visible, false);
  const input = '[2] 晚上好\n[1] 早上好';
  assert.equal(reader.applyMangaText(manga.source, input), '');
  assert.equal(reader.mangaSheetVisible, false);
  assert.deepEqual(structuredClone(manga.page.regions), [region('早上好'), region('晚上好', 0.7)]);
  await press();
  assert.equal(manga.visible, false);
  await reader.toggleMangaTranslation(true);
  assert.equal(reader.mangaSheetVisible, true);
  assert.equal(manga.appliedText, input);
  assert.deepEqual(state.read, [uri]);
  manga.reset();
  assert.equal(manga.appliedText, '');
  assert.equal(manga.source.regions.length, 0);
});

test('forced system translation bypasses an installed model and rejects a stale source', async () => {
  const { reader, state, manga } = fixture();
  await reader.toggleMangaTranslation(true);
  assert.equal(reader.mangaSheetVisible, true);
  assert.equal(state.calls.length, 0);
  const old = manga.source;
  reader.readerPageSourceGeneration++;
  assert.match(reader.applyMangaText(old, '你好'), /页面已切换/);
  assert.equal(manga.visible, false);
  manga.reset();
  assert.throws(() => manga.applyText(old, '你好'), /页面已切换/);
});

test('optional import enables automatic inference and removal restores system translation', async () => {
  const { reader, state, press, manga } = fixture();
  state.installed = false;
  state.pick = Promise.resolve(true);
  await reader.changeMangaModel(false);
  assert.equal(state.read.length, 0);
  await press();
  assert.equal(state.calls.length, 1);
  assert.equal(manga.visible, true);
  await reader.changeMangaModel(true);
  assert.equal(state.installed, false);
  assert.equal(manga.visible, false);
  assert.equal(reader.mangaButtonLabel(), '系统翻译');
});

test('a model import finishing in the background never launches OCR or posts a toast', async () => {
  const { reader, state } = fixture();
  state.installed = false;
  state.pick = Promise.resolve(true);
  const finish = reader.changeMangaModel(false);
  reader.onPageHide();
  await finish;
  assert.equal(reader.readerModelReady, true);
  assert.equal(reader.readerModelBusy, false);
  assert.deepEqual(state.read, []);
  assert.deepEqual(state.toasts, []);
});

test('cancelled OCR drains before admitting a retry and never starts inference', async () => {
  const { reader, state, press, manga } = fixture();
  const waiting = Promise.withResolvers();
  state.ocr = waiting.promise;
  const finish = press();
  assert.equal(reader.mangaButtonLabel(), '取消翻译');
  await press();
  await press();
  waiting.resolve([region('delayed')]);
  await finish;
  assert.equal(state.read.length, 1);
  assert.equal(state.calls.length, 0);
  assert.equal(manga.visible, false);
  assert.equal(manga.status, '');
  state.ocr = [region('retry')];
  await press();
  assert.equal(manga.visible, true);
});

test('late results after cancel, page turn, source replacement or route exit are discarded', async () => {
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
    if (action === 'file') state.ready = uri + '2';
    if (action === 'exit') reader.nativeViewMode = 'detail';
    waiting.resolve(['再见']);
    await finish;
    assert.equal(state.cancelled, ['cancel', 'background'].includes(action) ? 1 : 0);
    assert.equal(state.timers.size, 0);
    assert.equal(manga.visible, false);
    assert.deepEqual(state.toasts, []);
  }
});

test('auto paging stops before system translation opens and cannot interrupt active inference', async () => {
  const { reader, state, press } = fixture();
  reader.startReaderAutoTransfer();
  state.installed = false;
  await press();
  assert.equal(reader.readerAutoTransferring, false);
  assert.equal(state.timers.size, 0);
  reader.mangaSheetVisible = false;
  state.installed = true;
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
  for (const answers of [[], [''], ['English'], ['译文<｜hy_User｜>'], ['一样'.repeat(6)], undefined]) {
    const { state, press, manga } = fixture();
    state.answers = answers ?? { then(_ok, reject) { reject(new Error('private source')); } };
    await press();
    assert.equal(manga.visible, false);
    assert.equal(state.toasts.length, 1);
    assert.doesNotMatch(state.toasts[0], /private/);
    assert.equal(state.timers.size, 0);
  }
});

test('bounds per-page inference, skips long input and masks only translated bubbles', async () => {
  const { state, press, manga } = fixture();
  state.ocr = [region('A'.repeat(241)), ...Array.from({ length: 35 }, (_, i) => region('line' + i))];
  state.answers = Array(32).fill('你好');
  state.answers[5] = '';
  await press();
  assert.equal(state.calls[0][1].length, 32);
  assert.equal(state.calls[0][1][0], 'line0');
  assert.equal(manga.page.regions.length, 31);
  assert.match(state.toasts[0], /5 处保留原文/);
});
