import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Exercise production sizing, preferences and scroll callbacks. ArkUI layout and
// native gesture recognition still require a foldable/tablet or simulator.
const read = file => readFileSync(new URL('../entry/src/main/ets/' + file, import.meta.url), 'utf8');
const layout = read('components/WaterfallLayout.ets');
const page = read('pages/Index.ets');
const constants = read('constants/AppConstants.ets').split('\n')
  .filter(line => /^export const (NAV_|MY_PAGE_FINE|HOME_PAGE_|LIBRARY_|PAGE_SIDE_GUTTER)/.test(line)).join('\n');
const restore = page.match(/^    this\.waterfallLargeCards = this\.readBoolean\(.+;$/m)?.[0];
assert.ok(restore, 'Read the saved mode during startup');

function pageMethod(name) {
  const start = page.indexOf('\n  private ' + name + '(');
  const end = page.indexOf('\n  }', start);
  assert.ok(start >= 0 && end > start, 'Missing Index method ' + name);
  return page.slice(start, end + 4);
}

const methods = ['waterfallContentWidth', 'currentWaterfallScroller', 'handleWaterfallPinch', 'keepWaterfallAnchor',
  'shouldLoadWaterfallByRemainingContent', 'normalizeScrollOffset', 'currentScrollerOffsetY',
  'currentGalleryListScroller', 'currentHomeScroller', 'currentSearchScroller', 'currentLibraryScroller',
  'hasVisibleNativeSubPage', 'readBoolean', 'writeValue'].map(pageMethod).join('\n');
const program = [
  layout, constants, page.match(/^const WATERFALL_LOAD_REMAINING_RATIO.*;$/m)[0],
  'class Index { restoreMode() {', restore, '}', methods, '}',
  '({ Index, standardWaterfallColumns, waterfallTemplate, waterfallCoverHeight, waterfallLargeCardsAfterPinch,',
  'NAV_HOME, NAV_LIBRARY, NAV_SEARCH, NAV_SETTINGS, MY_PAGE_FINE, HOME_PAGE_TOP, LIBRARY_DOWNLOADS, LIBRARY_FAVORITES, WATERFALL_LARGE_CARDS_KEY })'
].join('\n').replace(/^export /gm, '');
const api = vm.runInNewContext(stripTypeScriptTypes(program));

function createPage(store = new Map(), width = 600) {
  const index = new api.Index();
  const listener = new Set();
  const observer = {
    on(event, callback) { assert.equal(event, 'didLayout'); listener.add(callback); },
    off(event, callback) { assert.equal(event, 'didLayout'); listener.delete(callback); }
  };
  function scroller() {
    return {
      position: 900,
      currentOffset() { return { yOffset: this.position }; },
      scrollTo({ yOffset }) { this.position = yOffset; }
    };
  }
  Object.assign(index, {
    activeSection: api.NAV_HOME, nativeViewMode: 'list', pageViewportWidth: width, pageViewportHeight: 800,
    fineViewSelectedIndexes: [0],
    homeScroller: scroller(), searchScroller: scroller(), libraryScroller: scroller(), fineShelfScroller: scroller(),
    getUIContext: () => ({ getUIObserver: () => observer }),
    settingsStore: {
      getSync: (key, fallback) => store.get(key) ?? fallback,
      putSync: (key, value) => store.set(key, value),
      flushSync() { index.flushes++; }
    },
    flushes: 0, listener
  });
  index.restoreMode();
  return index;
}

test('standard columns match the prior closest-width rule and large covers follow the column count', () => {
  for (let width = 1; width <= 1920; width++) {
    let expected = 2;
    const distance = n => Math.abs((width - 10 * (n - 1)) / n - 176);
    for (let n = 3; n <= 14; n++) {
      if (distance(n) < distance(expected)) expected = n;
    }
    assert.equal(api.standardWaterfallColumns(width), expected);
    assert.equal(api.waterfallTemplate(width, false).split(' ').length, expected);
    assert.equal(api.waterfallTemplate(width, true).split(' ').length, Math.max(2, expected - 1));
  }
  assert.equal(api.waterfallTemplate(550, false), '1fr 1fr 1fr');
  assert.equal(api.waterfallTemplate(550, true), '1fr 1fr');
  for (const [pages, height] of [[80, 154], [81, 188], [120, 188], [121, 208]]) {
    assert.equal(api.waterfallCoverHeight(pages, 550, false), height);
    assert.equal(api.waterfallCoverHeight(pages, 370, true), height);
    assert.ok(api.waterfallCoverHeight(pages, 930, true) > height);
  }
});

test('only deliberate changes persist, folding preserves the preference and restart restores both modes', () => {
  const store = new Map();
  const flow = { getItemIndex: () => -1 };
  const first = createPage(store);
  assert.equal(first.waterfallLargeCards, false);
  for (const scale of [0, NaN, Infinity, 0.8, 1.1]) first.handleWaterfallPinch({ scale }, flow);
  assert.equal(first.flushes, 0);
  first.handleWaterfallPinch({ scale: 1.3 }, flow);
  first.handleWaterfallPinch({ scale: 1.4 }, flow);
  assert.equal(first.flushes, 1);
  assert.equal(store.get(api.WATERFALL_LARGE_CARDS_KEY), true);
  const restarted = createPage(store, 390);
  assert.equal(restarted.waterfallLargeCards, true);
  restarted.handleWaterfallPinch({ scale: 0.7 }, flow);
  assert.equal(restarted.flushes, 0);
  restarted.pageViewportWidth = 1000;
  restarted.handleWaterfallPinch({ scale: 0.7 }, flow);
  assert.equal(restarted.flushes, 1);
  assert.equal(createPage(store).waterfallLargeCards, false);
});

test('ranking, search, favorites, downloaded and translated galleries keep the same pinch anchor', () => {
  for (const [section, panel, controller] of [
    [api.NAV_HOME, undefined, 'currentHomeScroller'],
    [api.NAV_SEARCH, undefined, 'currentSearchScroller'],
    [api.NAV_LIBRARY, api.LIBRARY_FAVORITES, 'currentLibraryScroller'],
    [api.NAV_LIBRARY, api.LIBRARY_DOWNLOADS, 'currentLibraryScroller'],
    [api.NAV_SETTINGS, undefined, 'fineShelfScroller']
  ]) {
    const index = createPage();
    Object.assign(index, { activeSection: section, libraryPanel: panel, homePage: api.HOME_PAGE_TOP });
    if (section === api.NAV_SETTINGS) index.myPage = api.MY_PAGE_FINE;
    const outer = section === api.NAV_SETTINGS ? index[controller] : index[controller]();
    assert.equal(index.currentWaterfallScroller(), outer);
    const flow = {
      getItemIndex(x, y) { assert.equal(x, 160); assert.equal(y, 1250); return 12; },
      getItemRect(i) {
        assert.equal(i, 12);
        return index.waterfallLargeCards ? { y: 1800, height: 400 } : { y: 1100, height: 300 };
      }
    };
    index.handleWaterfallPinch({ scale: 1.35, pinchCenterX: 160, pinchCenterY: 1250 }, flow);
    assert.equal(index.listener.size, 1);
    for (const callback of index.listener) callback();
    assert.equal(index.listener.size, 0);
    assert.equal(outer.position, 1650);
  }
});

test('a pinch centered between columns and rows follows the nearest card edge through reflow', () => {
  const index = createPage();
  const flow = {
    getItemIndex(x, y) { return x > 295 && y > 1256 ? 17 : -1; },
    getItemRect(i) {
      assert.equal(i, 17);
      return index.waterfallLargeCards ? { y: 1700, height: 420 } : { y: 1256, height: 300 };
    }
  };
  index.handleWaterfallPinch({ scale: 1.25, pinchCenterX: 290, pinchCenterY: 1250 }, flow);
  assert.equal(index.listener.size, 1);
  for (const callback of index.listener) callback();
  assert.equal(index.homeScroller.position, 900 + 1700 - 1256);
  assert.equal(index.listener.size, 0);
});

test('pagination uses the measured Scroll height, waits during requests and tolerates unbound controllers', () => {
  const index = createPage();
  const scroller = index.homeScroller;
  const shouldLoad = (loading = false, next = 'b') =>
    index.shouldLoadWaterfallByRemainingContent(scroller, [{}], loading, 'a', next, true);
  scroller.contentSize = () => ({ height: 3000 });
  assert.equal(shouldLoad(), false);
  scroller.contentSize = () => ({ height: 2000 });
  assert.equal(shouldLoad(), true);
  assert.equal(shouldLoad(true), false);
  assert.equal(shouldLoad(false, 'a'), false);
  scroller.contentSize = () => ({ height: 0 });
  assert.equal(shouldLoad(), false);
  scroller.contentSize = () => { throw new Error('unbound'); };
  assert.equal(shouldLoad(), false);
});

test('all six entry points share pinch settings and only galleries and downloads have footers', () => {
  assert.equal((page.match(/onPinch: this\.onWaterfallPinch,/g) || []).length, 6);
  assert.match(page, /gradientMask: \{ maskColor: Color\.Transparent, maskHeight: 0 \}/);
  for (const name of ['HomeGalleryPage', 'SearchResultsPage', 'FavoriteGalleryPage']) {
    const source = read('pages/gallery/' + name + '.ets');
    assert.match(source, /GalleryWaterfallView\(\{[\s\S]*largeCards: this\.largeCards,[\s\S]*onPinch: this\.onPinch,/);
    assert.doesNotMatch(source, /GalleryPagerBar\(\{/);
  }
  for (const name of ['components/GalleryWaterfallView.ets', 'download/DownloadQueueView.ets', 'reader/translation/FineQueueView.ets']) {
    const source = read(name);
    if (name === 'reader/translation/FineQueueView.ets') {
      assert.match(source, /WaterFlow\(\{ scroller: this\.flowScroller \}\)/);
    } else {
      assert.match(source, /WaterFlow\(\{ scroller: this\.flowScroller, footer: this\./);
    }
    assert.match(source, /height\(LayoutPolicy\.fixAtIdealSize\)/);
    assert.match(source, /enableScrollInteraction\(false\)/);
    assert.match(source, /PinchGesture\(\{ fingers: 2 \}\)/);
    assert.doesNotMatch(source, /nestedScroll\(/);
  }
});
