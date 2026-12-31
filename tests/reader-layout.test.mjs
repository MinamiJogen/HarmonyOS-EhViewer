import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../entry/src/main/ets/reader/' + name + '.ets', import.meta.url), 'utf8');
const typescript = ['ReaderLayout', 'ReaderPixelFilter', 'ReaderZoom'].map(source).join('\n')
  .replace(/^export /gm, '').replace(/^@Concurrent$/gm, '');
const { readerSpreads, readerSpreadIndex, readerTapCommand, readerPreset, copyReaderLayout, ReaderZoom, filterReaderPixels } =
  vm.runInNewContext(stripTypeScriptTypes(typescript + '\n({ readerSpreads, readerSpreadIndex, readerTapCommand, readerPreset, copyReaderLayout, ReaderZoom, filterReaderPixels })'));
const pairs = rows => Array.from(rows, row => [row.first, row.second]);

test('cover, shift, portrait stacking and landscape illustrations retain physical page anchors', () => {
  const aspect = new Map([.65, .72, .74, .8, 1.6, 1.8, .62, .66].map((n, i) => [i, n]));
  const standard = readerSpreads(8, true, true, false, aspect);
  assert.deepEqual(pairs(standard), [[0, -1], [1, 2], [3, -1], [4, -1], [5, -1], [6, 7]]);
  assert.deepEqual(pairs(readerSpreads(8, true, true, true, aspect)).slice(0, 3), [[0, -1], [1, -1], [2, 3]]);
  assert.deepEqual(pairs(readerSpreads(8, true, false, false, aspect)).slice(0, 2), [[0, 1], [2, 3]]);
  const portrait = readerSpreads(8, false, true, false, aspect);
  assert.deepEqual(pairs(portrait), [[0, -1], [1, 2], [3, -1], [4, 5], [6, 7]]);
  for (let i = 0; i < 8; ++i) {
    for (const rows of [standard, portrait]) {
      assert.ok(pairs(rows)[readerSpreadIndex(rows, i)].includes(i));
    }
  }
});

test('all physical pages appear once under every pairing mode as dimensions arrive', () => {
  const map = new Map();
  for (let count = 0; count < 75; count++) {
    map.set(count, count % 7 === 3 ? 1.85 : .4);
    for (const wide of [false,true]) for (const cover of [false,true]) for (const offset of [false,true]) {
      const rows = readerSpreads(80, wide, cover, offset, map);
      const pages = pairs(rows).flat().filter(n => n >= 0);
      assert.deepEqual(pages, Array.from({ length: 80 }, (_, i) => i));
      if (cover) assert.equal(rows[0].second, -1);
    }
  }
});

test('pair offset takes effect after a deep seek with no preceding pages decoded', () => {
  const aspect = new Map([[151, .73], [152, .68], [153, .7]]);
  const rows = readerSpreads(160, true, true, false, aspect);
  const shifted = readerSpreads(160, true, true, true, aspect);
  assert.deepEqual(pairs(rows)[readerSpreadIndex(rows, 152)], [151, 152]);
  assert.deepEqual(pairs(shifted)[readerSpreadIndex(shifted, 152)], [152, 153]);
});

test('all tap modes preserve a menu area and mirror the side targets for RTL', () => {
  for (const rtl of [true, false]) {
    for (let mode = 0; mode < 5; mode++) assert.equal(readerTapCommand(.50, mode, 100, rtl), 0);
    const sign = rtl ? 1 : -1;
    assert.equal(readerTapCommand(.2, 0, 30, rtl), sign);
    assert.equal(readerTapCommand(.2, 1, 30, rtl), -sign);
    assert.equal(readerTapCommand(.2, 0, 12, rtl), 0);
    assert.equal(readerTapCommand(.95, 2, 30, rtl), 1);
    assert.equal(readerTapCommand(.05, 3, 30, rtl), -1);
    assert.equal(readerTapCommand(.05, 4, 30, rtl), 0);
  }
});

test('page scaling and initial corner affect real geometry and permit panning at base zoom', () => {
  const zoom = new ReaderZoom();
  zoom.setViewport(400, 600);
  zoom.setImage(800, 2400);
  zoom.configure('1', '0', 150);
  assert.deepEqual([zoom.scale, zoom.x, zoom.y], [2, 0, 300]);
  zoom.beginPan();
  zoom.pan(0, -650);
  assert.equal(zoom.y, -300);
  assert.equal(zoom.edgeDrag(0, -650, true), 0);
  assert.equal(zoom.edgeDrag(0, -800, true), -1);
  zoom.configure('2', '0', 150);
  assert.deepEqual([zoom.scale, zoom.x, zoom.y], [1, 0, 0]);
  zoom.setImage(1600, 600);
  zoom.configure('2', '1', 150);
  assert.deepEqual([zoom.scale, zoom.x, zoom.y], [4, -600, 0]);
  zoom.configure('2', '0', 150);
  assert.equal(zoom.x, 600);
  zoom.configure('0', '4', 150);
  assert.equal(zoom.scale, 4);
  zoom.configure('4', '4', 150);
  assert.equal(zoom.scale, 1.5);
});

test('per-book layout snapshots do not mutate a named preset', () => {
  const preset = readerPreset(3);
  const saved = copyReaderLayout(preset);
  saved.direction = '0';
  assert.equal(preset.direction, '2');
  assert.equal(preset.continuous, true);
  assert.equal(readerPreset(1).dual, true);
});

function art(border, fill) {
  const bytes = new Uint8Array(80 * 80 * 4);
  for (let i = 0; i < 6400; i++) {
    const x = i % 80, y = Math.floor(i / 80);
    const code = x < 8 || x >= 72 || y < 8 || y >= 72 ? border : fill;
    bytes.set([code, code, code, 255], 4 * i);
  }
  return bytes;
}

test('edge detector trims only uniform black and white edges and leaves original bytes untouched', () => {
  for (const [border, expected] of [[0,68],[255,68],[162,80],[113,80]]) {
    const input = art(border, 113);
    const original = input.slice();
    const output = new Uint32Array(filterReaderPixels(input.buffer, 80, 80, true, 0, 0, 0, 0, false));
    assert.deepEqual([output[0], output[1]], [expected, expected]);
    assert.equal(output.length, expected ** 2 + 2);
    assert.deepEqual(input, original);
  }
  const blank = art(255, 255);
  assert.equal(new Uint32Array(filterReaderPixels(blank.buffer,80,80,true,0,0,0,0,false))[0], 80);
});

test('filters preserve alpha, operate on highlights and shadows and emit 10-bit HLG data', () => {
  const input = art(30, 110);
  const filter = (b,c,e,s,h) => new Uint32Array(filterReaderPixels(input.buffer,80,80,false,b,c,e,s,h));
  const untouched = filter(0,0,0,0,false);
  assert.equal(untouched[2] & 255, 30);
  assert.equal(filter(15,0,0,0,false)[2] & 255, 53);
  assert.ok((filter(0,25,0,0,false)[2] & 255) < 30);
  assert.equal(filter(0,0,100,0,false)[2] & 255, 60);
  assert.ok((filter(0,0,0,80,false)[80*9+8+2] & 255) > 110);
  const hdr = filter(0,0,0,0,true);
  assert.equal(hdr[2] >>> 30, 3);
  assert.ok((hdr[2] & 1023) < (hdr[80*9+8+2] & 1023));
});

const layout = source('ReaderLayout').replace(/^export /gm, '');
const { validReaderLayout, nextReaderBookKey, passesReaderEnd } =
  vm.runInNewContext(stripTypeScriptTypes(layout + '\n({ validReaderLayout, nextReaderBookKey, passesReaderEnd })'));

test('only a forward swipe beyond the last page advances the book', () => {
  assert.equal(passesReaderEnd('1', 100, 3), true);
  assert.equal(passesReaderEnd('0', -100, 3), true);
  assert.equal(passesReaderEnd('2', 0, -100), true);
  assert.equal(passesReaderEnd('1', 10, 3), false);
  assert.equal(passesReaderEnd('0', 100, 3), false);
  assert.equal(passesReaderEnd('2', 115, -100), false);
});

test('reading order is scoped to the shelf, skips unavailable books and never wraps around', () => {
  const available = ['e-11','e-26','ex-26','e-22'];
  const filtered = ['e-26','e-27','e-11'];
  assert.equal(nextReaderBookKey('e-26', filtered, available), 'e-11');
  assert.equal(nextReaderBookKey('e-11', filtered, available), '');
  assert.equal(nextReaderBookKey('ex-26', filtered, available), 'e-22');
  assert.equal(nextReaderBookKey('e-26', [], available), 'ex-26');
  assert.equal(nextReaderBookKey('e-0', [], available), '');
});

test('malformed presets cannot address unregistered controls', () => {
  for (let i = 0; i < 4; i++) assert.equal(validReaderLayout(readerPreset(i)), true);
  for (const value of [null, {}, { ...readerPreset(3), dual:true }, { ...readerPreset(0), doubleTap:4 },
    { ...readerPreset(0), tapMode:1.7 }, { ...readerPreset(3), exposure:1000 }]) {
    assert.equal(validReaderLayout(value), false);
  }
});

function readerFixture() {
  const index = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
  const names = ['readReaderLayout', 'setReaderLayout', 'normalizeReaderSettingValue', 'flushReaderLayout',
    'readerBookId', 'isReaderContainScaling', 'loadReaderBookOptions', 'stopReaderRuntimeState', 'onReaderEntered',
    'loadNativeReaderByPageUrl', 'loadOfflineReader', 'refreshReaderInput', 'readerCanTakeInput',
    'shouldShowAppLockOverlay', 'nextReaderBook', 'saveReaderNote'];
  const methods = names.map(name => {
    const pos = index.search(new RegExp('\\n  private (?:async )?' + name + '\\('));
    assert.notEqual(pos, -1, 'missing ' + name);
    return index.slice(pos, index.indexOf('\n  }', pos) + 4);
  });
  const keys = readFileSync(new URL('../entry/src/main/ets/constants/AppConstants.ets', import.meta.url), 'utf8')
    .split('\n').filter(line => /^export const READER_(?:KEY_|\w+_VALUES)/.test(line)).join('\n').replaceAll('export ', '');
  const ready = [{ site:'e', gid:10, status:'ready' }, { site:'e', gid:12, status:'ready' }];
  const values = new Map();
  const events = [];
  const Reader = vm.runInNewContext(stripTypeScriptTypes([keys,layout, '(class Reader {', ...methods, '})'].join('\n')), {
    DOWNLOAD_STATUS_DONE: 'ready', downloadRuntime: { readingOrder:['e-10','e-12'] },
    writeReaderThumb: async () => {}, fileIo: { accessSync: () => false },
    clampNumber: (n, min, max) => Math.min(max, Math.max(min, n)),
    setTimeout() { return 0; }, clearTimeout() {}
  });
  const reader = Object.assign(new Reader(), {
    readString: (key, fallback) => values.get(key) ?? fallback,
    writeValue: (key, value) => { values.set(key, value); return true; },
    nativeDetail: ready[0], nativeViewMode: 'reader', siteMode: 'e', readerActiveBook:'e-10',
    readerAutoNextBook:true, readerAutoTransferring:true, readerRememberBook:true, offlineReaderActive:true,
    updatePopupPageVisible:true, readerVolumePage:true, readerLoadSerial:0, downloadItems:ready,
    downloadItemsSource: () => ready,
    readerInput: { enable(on) { events.push('keys ' + on); return true; } },
    readerPageDataSource: { reload() {} }, readerPreloader: { ready() {} },
    readerNoteFile: () => '/test', readerNoteRevision:0, readerMarks:[],
    hideReaderTopInfo() {}, applyReaderWindowState() {}, cancelReaderPrefetchWindow() {}, refreshMangaModel() {},
    stopReaderClockTicker() { events.push('clock stop'); }, stopReaderAutoTransfer() { this.readerAutoTransferring = false; },
    startReaderClockTicker() { events.push('clock start'); }, startReaderAutoTransfer() { this.readerAutoTransferring = true; },
    createNativeDetailFromRecord: r => r, localReaderPageUrl: () => 'local://page/1', persistCurrentReaderProgress() {},
    recordHistory() {}, refreshReaderBatteryText() {}, toast() {}, isLocalReaderPageUrl: () => true,
    parseReaderPagePosition: () => 0, readerPlaceholderPage: () => ({ pageLabel:'1' }),
    rebuildReaderPageDataSource() { events.push('reload'); }
  });
  return { reader, values, events };
}

test('book options flush in flight slider changes on exit and never bleed into the global settings', () => {
  const { reader, values } = readerFixture();
  reader.setReaderLayout(readerPreset(3));
  reader.setReaderLayout({ ...readerPreset(3), sharpness:25 });
  reader.stopReaderRuntimeState();
  assert.equal(reader.readerLayout.continuous, false);
  assert.equal(reader.readerLayout.sharpness, 0);
  assert.equal(JSON.parse(values.get('reader_layout_e-10')).sharpness, 25);
  values.set('reader_default_layout', JSON.stringify(readerPreset(1)));
  reader.loadReaderBookOptions();
  assert.equal(reader.readerLayout.sharpness, 25);
  reader.stopReaderRuntimeState();
  assert.equal(reader.readerLayout.dual, true);
  values.set('reader_layout_e-10', '{"partial":true}');
  reader.loadReaderBookOptions();
  assert.equal(reader.readerLayout.dual, true);
});

test('a saved standalone cover survives closing and reopening the same book', () => {
  const { reader } = readerFixture();
  const selected = readerPreset(1);
  assert.equal(selected.cover, false);
  selected.cover = true;
  reader.setReaderLayout(selected);
  reader.stopReaderRuntimeState();
  reader.loadReaderBookOptions();
  assert.equal(reader.readerLayout.dual, true);
  assert.equal(reader.readerLayout.cover, true);
  reader.nativeDetail = { gid:12 };
  reader.loadReaderBookOptions();
  assert.equal(reader.readerLayout.cover, false);
});

test('advancing an offline book re-enters the reader, rebinds keys and restarts the clock and auto paging', async () => {
  const { reader, values, events } = readerFixture();
  values.set('reader_layout_e-12', JSON.stringify(readerPreset(3)));
  await reader.nextReaderBook();
  assert.equal(reader.readerActiveBook, 'e-12');
  assert.equal(reader.readerLayout.continuous, true);
  assert.equal(reader.readerAutoTransferring, true);
  assert.deepEqual(events, ['keys false', 'clock stop', 'reload', 'keys true', 'clock start']);
  await reader.nextReaderBook();
  assert.equal(reader.readerAutoTransferring, false);
});

test('favorite, bookmark and note coexist, reload per book and can be removed individually', () => {
  const { reader } = readerFixture();
  Object.assign(reader, { readerMarkedPage: 1, readerNoteInput: '  note  ', readerIsFavorite:true, readerIsBookmark:true });
  reader.saveReaderNote();
  reader.loadReaderBookOptions();
  assert.deepEqual(JSON.parse(JSON.stringify(reader.readerMarks)), [{ page:1, bookmark:true, favorite:true, text:'note' }]);
  Object.assign(reader, { readerMarkedPage:1, readerIsFavorite:false, readerNoteInput:'' });
  reader.saveReaderNote();
  assert.equal(reader.readerMarks[0].bookmark, true);
  reader.readerIsBookmark = false;
  reader.saveReaderNote();
  reader.loadReaderBookOptions();
  assert.equal(reader.readerMarks.length, 0);
});

test('mark switches preserve the stored note until its own save button is used', () => {
  const { reader } = readerFixture();
  Object.assign(reader, { readerMarkedPage: 6, readerNoteInput: 'saved', readerIsFavorite:false, readerIsBookmark:false });
  reader.saveReaderNote();
  reader.readerNoteInput = 'draft';
  reader.readerIsFavorite = true;
  reader.saveReaderNote(false);
  assert.equal(reader.readerMarks[0].text, 'saved');
  assert.equal(reader.readerMarks[0].favorite, true);
  reader.saveReaderNote();
  assert.equal(reader.readerMarks[0].text, 'draft');
  reader.writeValue = () => false;
  reader.readerIsFavorite = false;
  reader.saveReaderNote(false);
  assert.equal(reader.readerIsFavorite, true);
});

test('volume keys throttle repeated presses, unregister only their callbacks and revert a failed subscription', () => {
  const script = source('ReaderInput').replace(/^import .*$/gm, '').replace('export class', 'class') + '\nReaderInput';
  let now = 1000, failSecond = false;
  const callbacks = new Map(), steps = [];
  const ReaderInput = vm.runInNewContext(stripTypeScriptTypes(script), {
    KeyCode: { KEYCODE_VOLUME_UP: 10, KEYCODE_VOLUME_DOWN:11 },
    Date: { now: () => now },
    inputConsumer: {
      on(event, config, fn) {
        assert.equal(event,'keyPressed');
        assert.equal(config.action,1);
        if (config.key === 11 && failSecond) throw new Error('unsupported');
        callbacks.set(config.key, fn);
      },
      off(event, fn) {
        assert.equal(event,'keyPressed');
        assert.equal(typeof fn, 'function');
        for (const [key, cb] of callbacks) if (cb === fn) callbacks.delete(key);
      }
    }
  });
  const input = new ReaderInput(next => steps.push(next));
  assert.equal(input.enable(true), true);
  callbacks.get(10)();
  callbacks.get(10)();
  now += 200;
  callbacks.get(11)();
  assert.deepEqual(steps, [false,true]);
  input.enable(false);
  assert.equal(callbacks.size, 0);
  failSecond = true;
  assert.equal(input.enable(true), false);
  assert.equal(callbacks.size, 0);
});
