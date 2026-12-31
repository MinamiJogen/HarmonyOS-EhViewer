import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Run the real reader component's lifecycle, input and projection methods.
// Only the ArkUI rendering surface, timers and image loader are substituted.
const read = name => readFileSync(new URL('../entry/src/main/ets/' + name, import.meta.url), 'utf8');
const page = read('pages/reader/ReaderPage.ets');
const index = read('pages/Index.ets');
const layout = read('reader/ReaderLayout.ets').replace(/^export /gm, '');
const data = page.slice(page.indexOf('export class ReaderPageDataSource'), page.indexOf('const EMPTY_READER_VIRTUAL_PAGE'))
  .replace('export class', 'class');
const spreadData = page.slice(page.indexOf('class ReaderSpreadData'), page.indexOf('@Component\nexport struct ReaderSwiperView'));
const component = page.slice(page.indexOf('export struct ReaderSwiperView'), page.indexOf('  @Builder\n  private Slot('))
  .replace('export struct', 'class').replace(/@(State|Watch|Prop)(\('[^']+'\))? /g, '') + '\n}';
const methods = ['goReaderPrevious', 'goReaderNext', 'seekReaderPage', 'handleReaderSwiperChange',
  'readerInteractionChanged', 'startReaderAutoTransfer', 'pauseReaderAutoTransfer', 'stopReaderAutoTransfer',
  'readerPageIndexForSwiperIndex', 'readerSwiperIndexForPageIndex', 'isReaderReverseSwiperOrder',
  'isReaderVerticalDirection', 'readerTopPageText', 'readerModeSelected', 'canShiftNativeReaderBackward', 'canShiftNativeReaderForward']
  .map(name => {
    const pos = index.indexOf('  private ' + name + '(');
    assert.notEqual(pos, -1, 'missing ' + name);
    return index.slice(pos, index.indexOf('\n  }', pos) + 4);
  });
const script = stripTypeScriptTypes([layout, data, spreadData, component, 'class Index {', ...methods, '}',
  '({ReaderSwiperView, Index, readerPreset})'].join('\n'));

function fixture({ count = 12, direction = '1', width = 390, height = 850, start = 0 } = {}) {
  let serial = 0;
  const timers = new Map();
  const intervals = new Map();
  const flush = () => {
    while (timers.size) {
      const [id, fn] = timers.entries().next().value;
      timers.delete(id);
      fn();
    }
  };
  const { ReaderSwiperView, Index, readerPreset } = vm.runInNewContext(script, {
    SwiperController: class {}, Scroller: class {},
    TouchType: { Down:'down', Up:'up', Cancel:'cancel', Move:'move' },
    setInterval(fn, ms) { intervals.set(++serial, { fn, ms }); return serial; },
    clearInterval(id) { intervals.delete(id); },
    setTimeout(fn) { timers.set(++serial, fn); return serial; },
    clearTimeout(id) { timers.delete(id); },
    clampNumber: (n, a, b) => Math.min(b, Math.max(n, a))
  });
  const view = new ReaderSwiperView();
  const source = view.dataSource;
  const model = Object.assign(new Index(), {
    readerPageDataSource:source, nativeViewMode:'reader', nativeReaderPage: { pageIndex:start },
    readerSeekSignal:0, readerFirstSpreadPage:-1, readerLastSpreadPage:-1, readerLayout:readerPreset(1),
    readerDirection:direction, chains:0, activations:[],
    readerInteracting:false, readerAutoTransferTimerId:-1, readerAutoTransferSeconds:2,
    readerCanTakeInput() { return !this.readerSettingsVisible; },
    readerAutoPageReady() { return true; },
    activateReaderPageIndex(page) {
      assert.ok(page >= 0 && page < source.totalCount());
      this.activations.push(page);
      this.nativeReaderPage.pageIndex = page;
      view.currentIndex = this.readerSwiperIndexForPageIndex(page, source.totalCount());
      view.selectionMoved();
    },
    readerProgressText() { return String(this.nativeReaderPage.pageIndex + 1); },
    nextReaderBook() { this.chains++; }
  });
  source.reload(count, direction === '1', 5);
  model.readerLayout.direction = direction;
  Object.assign(view, {
    layout:model.readerLayout, screenWidth:width, screenHeight:height, sourceVersion:5,
    currentIndex:model.readerSwiperIndexForPageIndex(start, count),
    onIndexChange:i => model.handleReaderSwiperChange(i),
    onInteraction:active => model.readerInteractionChanged(active),
    onSpread(a, b) { model.readerFirstSpreadPage = a; model.readerLastSpreadPage = b; }
  });
  const range = () => [model.readerFirstSpreadPage, model.readerLastSpreadPage];
  const resize = (w, h) => {
    view.screenWidth = w;
    view.resize();
    view.screenHeight = h;
    view.resize();
  };
  view.aboutToAppear();
  const touch = (type, version, ...ids) => view.trackTouch({ type, changedTouches:ids.map(id => ({id})) }, version);
  return { view, model, source, range, flush, resize, touch, intervals };
}

test('fine overlays use physical page indices on spreads and strips, excluding old generations and hidden rows', () => {
  const { view } = fixture({ direction:'1', width:850, height:390 });
  const reads = [];
  view.fineRegionsFor = i => { reads.push(i); return [{ text:'页' + i }]; };
  const get = (pageIndex, generation = 5) => view.selectedFineRegions({ pageIndex, generation })[0]?.text;
  assert.equal(get(0), undefined);
  view.fineRevision = 0;
  assert.equal(get(0), '页0');
  assert.equal(get(1), '页1');
  assert.equal(get(2), undefined);
  view.layout.continuous = true;
  view.firstVisible = 3;
  view.lastVisible = 5;
  assert.equal(get(2), undefined);
  assert.equal(get(3), '页3');
  assert.equal(get(4), '页4');
  assert.equal(get(5), '页5');
  assert.equal(get(6), undefined);
  view.sourceVersion = 6;
  assert.equal(get(4), undefined);
  assert.equal(get(4, 6), '页4');
  view.fineRevision = -1;
  assert.equal(get(4, 6), undefined);
  assert.deepEqual(reads, [0, 1, 3, 4, 5, 4]);
});

test('mode highlight and both progress labels survive cover-only settings and a live phone unfold', () => {
  const { model, resize, flush, range } = fixture({width:380, height:814, direction:'1'});
  const selected = () => [0,1,2,3].filter(i => model.readerModeSelected(i));
  Object.assign(model.readerLayout, { cover:true, crop:true });
  resize(709,744);
  flush();
  assert.deepEqual(selected(), [1]);
  model.goReaderNext();
  assert.deepEqual(range(), [1,2]);
  assert.equal(model.readerTopPageText(), '2–3 / 12');
  assert.match(index, /Text\(this\.readerScrubPage >= 0 \?[\s\S]*?:\s*this\.readerTopPageText\(\)\)/);
  Object.assign(model.readerLayout, { dual:false, continuous:true, direction:'2' });
  assert.deepEqual(selected(), [3]);
  Object.assign(model.readerLayout, { continuous:false, direction:'0' });
  assert.deepEqual(selected(), [2]);
  model.readerLayout.direction = '1';
  assert.deepEqual(selected(), [0]);
});

for (const [name, width, height, horizontal] of [
  ['narrow portrait phone', 390, 850, false], ['slightly taller unfolded display', 742, 985, true],
  ['near square', 858, 880, true], ['landscape', 1180, 700, true]
]) {
  for (const direction of ['0', '1']) {
    test(name + ' opens a cold pair and steps by spreads in ' + (direction === '1' ? 'RTL' : 'LTR'), () => {
      const { view, model, range, flush } = fixture({ width, height, direction });
      const version = view.spreadVersion;
      assert.equal(view.spreadData.horizontal, horizontal);
      assert.deepEqual(range(), [0, 1]);
      assert.ok(view.selectedPage(0) && view.selectedPage(1));
      assert.equal(model.readerTopPageText(), '1–2 / 12');
      for (const n of [1,0,2,3,7]) view.reportAspect(n, 0.667, 5);
      flush();
      assert.equal(view.spreadVersion, version, 'portrait decoding did not rebuild the pager');
      const step = direction === '1' ? -1 : 1;
      view.changeGroup(view.groupIndex + step, version);
      assert.deepEqual(range(), [2, 3]);
      model.goReaderNext();
      assert.deepEqual(range(), [4, 5]);
      model.goReaderPrevious();
      assert.equal(model.nativeReaderPage.pageIndex, 2);
      model.seekReaderPage(3);
      assert.deepEqual(range(), [2, 3]);
      model.goReaderPrevious();
      assert.equal(model.nativeReaderPage.pageIndex, 0);
      assert.equal(model.canShiftNativeReaderBackward(), false);
      model.seekReaderPage(10);
      assert.equal(model.canShiftNativeReaderForward(), false);
      model.goReaderNext();
      assert.equal(model.chains, 1);
    });
  }
}

test('folds, reverse order and stale Swiper events preserve the selected second page', () => {
  const { model, view, range, resize, flush, source } = fixture({ start:7 });
  assert.deepEqual(range(), [6,7]);
  const old = view.spreadVersion;
  view.zoomedPage = '7:5';
  resize(790, 920);
  resize(810, 919);
  resize(912, 951);
  flush();
  assert.equal(view.spreadVersion, old + 1);
  assert.equal(view.zoomedPage, '');
  assert.equal(view.spreadData.horizontal, true);
  view.changeGroup(0, old);
  assert.deepEqual(model.activations, []);
  assert.deepEqual(range(), [6,7]);
  for (const direction of ['0','1']) {
    model.readerDirection = direction;
    view.layout.direction = direction;
    source.reload(12, direction === '1', 5);
    view.currentIndex = model.readerSwiperIndexForPageIndex(7,12);
    view.layoutChanged();
    view.selectionMoved();
    flush();
    assert.deepEqual(range(), [6,7]);
    assert.equal(model.nativeReaderPage.pageIndex, 7);
    assert.equal(view.groupIndex, direction === '1' ? 2 : 3);
  }
  resize(390, 840);
  flush();
  assert.equal(view.spreadData.horizontal, false);
  assert.deepEqual(range(), [6,7]);
  assert.deepEqual(model.activations, []);
});

test('explicit cover, offset, odd tail and fast input use the same physical boundaries', () => {
  const { view, model, resize, range, flush, source } = fixture({ count: 11 });
  view.layout.cover = true;
  view.layoutChanged();
  assert.deepEqual(range(), [0,0]);
  resize(894, 920);
  flush();
  assert.deepEqual(range(), [0,0]);
  model.goReaderNext();
  assert.deepEqual(range(), [1,2]);
  view.layout.offset = true;
  view.layoutChanged();
  assert.deepEqual(range(), [1,1]);
  model.goReaderNext();
  assert.deepEqual(range(), [2,3]);
  // Multiple key presses can arrive before ArkUI propagates a changed index.
  view.selectionMoved = () => {};
  model.goReaderNext();
  model.goReaderNext();
  model.goReaderNext();
  model.goReaderNext();
  assert.deepEqual(model.activations, [1,2,4,6,8,10]);
  assert.equal(source.adjacentPage(10, false), 8);
  view.aboutToDisappear();
  assert.equal(source.adjacentPage(10, false), 9);
});

test('delayed landscape images wait through a swipe, keep the anchor and separate only where necessary', () => {
  const { view, model, range, flush, resize, touch } = fixture({ start:5 });
  const initial = view.spreadVersion;
  touch('down', initial, 0);
  view.reportAspect(4, 1.5, 5);
  view.reportAspect(5, 1.5, 5);
  flush();
  assert.equal(view.spreadVersion, initial);
  view.trackAnimation(true, initial);
  touch('up', initial, 0);
  flush();
  assert.equal(view.spreadVersion, initial);
  view.trackAnimation(false, initial);
  flush();
  assert.deepEqual(range(), [4,5]);
  resize(1100,750);
  flush();
  assert.deepEqual(range(), [5,5]);
  assert.equal(model.nativeReaderPage.pageIndex, 5);
  model.goReaderPrevious();
  assert.deepEqual(range(), [4,4]);
  model.goReaderPrevious();
  assert.deepEqual(range(), [2,3]);
});

for (const mode of ['single', 'spread', 'strip']) {
  test(mode + ' auto advance waits for every finger and the animation, then starts a full interval', () => {
    const { view, model, touch, intervals } = fixture({ direction:'0' });
    view.layout.dual = mode === 'spread';
    view.layout.continuous = mode === 'strip';
    view.layoutChanged();
    const version = mode === 'spread' ? view.spreadVersion : mode === 'single' ? -1 : undefined;
    model.startReaderAutoTransfer();
    const stale = intervals.get(model.readerAutoTransferTimerId);
    touch('down', version, 0);
    touch('down', version, 1);
    touch('up', version, 0);
    assert.equal(intervals.size, 0);
    stale.fn();
    assert.deepEqual(model.activations, []);
    view.trackAnimation(true, version);
    touch('up', version, 1);
    model.startReaderAutoTransfer();
    assert.equal(intervals.size, 0);
    assert.equal(model.readerAutoTransferring, true);
    view.trackAnimation(false, version);
    assert.equal(intervals.size, 1);
    const resumed = intervals.get(model.readerAutoTransferTimerId);
    assert.equal(resumed.ms, 2000);
    stale.fn();
    assert.deepEqual(model.activations, []);
    resumed.fn();
    assert.deepEqual(model.activations, [mode === 'spread' ? 2 : 1]);
  });
}

test('cancel, layout replacement and teardown clear input ownership and ignore stale callbacks', () => {
  const { view, model, touch, intervals } = fixture();
  const old = view.spreadVersion;
  model.startReaderAutoTransfer();
  touch('down', old, 0);
  touch('cancel', old);
  assert.equal(intervals.size, 1);
  view.trackAnimation(true, old);
  assert.equal(intervals.size, 0);
  view.layout.dual = false;
  view.layoutChanged();
  assert.equal(intervals.size, 1);
  touch('down', old, 1);
  view.trackAnimation(true, old);
  assert.equal(intervals.size, 1);
  touch('down', -1, 1);
  view.trackAnimation(true, -1);
  view.trackAnimation(false, -1);
  assert.equal(intervals.size, 0);
  model.readerSettingsVisible = true;
  touch('up', -1);
  assert.equal(model.readerInteracting, false);
  assert.equal(intervals.size, 0);
  model.readerSettingsVisible = false;
  touch('down', -1, 2);
  model.stopReaderAutoTransfer();
  view.aboutToDisappear();
  view.trackAnimation(true, -1);
  assert.equal(model.readerInteracting, false);
  assert.equal(intervals.size, 0);
});

test('new source, late image callback and growing page count cannot leave stale page IDs', () => {
  const { view, source, model, range, flush } = fixture({ count: 5, start: 4, direction: '0' });
  assert.deepEqual(range(), [4,4]);
  source.reload(8, false, 5);
  flush();
  assert.deepEqual(range(), [4,5]);
  const old = view.spreadVersion;
  source.reload(8, false, 6);
  view.sourceVersion = 6;
  view.resetSource();
  view.reportAspect(4, 1.5, 5);
  view.changeGroup(0, old);
  flush();
  assert.equal(view.aspects.size, 0);
  assert.deepEqual(range(), [4,5]);
  assert.equal(model.nativeReaderPage.pageIndex, 4);
  view.layout.dual = false;
  view.layoutChanged();
  assert.deepEqual(range(), [-1,-1]);
  model.goReaderNext();
  assert.equal(model.nativeReaderPage.pageIndex, 5);
});
