import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Run the production width calculation and check declarative bindings. ArkUI
// owns sheet placement, dragging and blur rendering, which need device checks.
const source = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
function method(name) {
  const start = source.indexOf('  private ' + name + '(');
  assert.notEqual(start, -1, name);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}

test('native bottom sheets use the current window width when folding and entering split screen', () => {
  const limit = source.split('\n').find(line => line.startsWith('const BOTTOM_SHEET_MAX_WIDTH:'));
  const page = vm.runInNewContext(stripTypeScriptTypes(`
    ${limit}
    new class {
      pageViewportWidth = 1;
      pageViewportHeight = 1;
      ${method('viewportLengthToNumber')}
      ${method('updatePageViewportSize')}
      ${method('bottomSheetWidth')}
    }();
  `));
  for (const width of [360, 430, 520, 600, 720, 840, 1280, 480, 360]) {
    page.updatePageViewportSize({ width, height: 900 });
    assert.equal(page.bottomSheetWidth(), width > 520 ? 520 : '100%');
  }
});

test('the panel width is set on all bindSheet surfaces, including the native header', () => {
  const bindings = [...source.matchAll(/\.bindSheet\(\$\$this\.(\w+),[\s\S]*?\n\s*\}\)/g)];
  assert.deepEqual(bindings.map(match => match[1]).sort(), [
    'detailActionSheetVisible', 'mangaSheetVisible', 'searchFilterSheetVisible', 'updateDetailsVisible', 'watchedTagSheetVisible'
  ]);
  for (const [options] of bindings) {
    assert.match(options, /width: this\.bottomSheetWidth\(\)/);
    assert.match(options, /preferType: SheetType\.BOTTOM/);
    assert.match(options, /systemMaterial: IMMERSIVE_SHEET_MATERIAL/);
  }
});

test('the filter title and chips share one modal header above a single vertical list', () => {
  const sheet = source.match(/\.bindSheet\(\$\$this\.searchFilterSheetVisible,[\s\S]*?\n      \}\)/)?.[0];
  assert.match(sheet, /showClose: false/);
  assert.doesNotMatch(sheet, /\btitle:/);
  const content = method('SearchFilterSheetContent');
  const body = method('SearchFilterSheetBody');
  assert.match(content, /HdsNavigation\(\)\s*\{\s*this\.SearchFilterSheetBody\(\);/);
  assert.match(content, /\.titleBar\(this\.searchFilterTitleOptions\(\)\)/);
  assert.match(content, /\.titleMode\(HdsNavigationTitleMode\.MODAL\)/);
  assert.match(content, /\.bindToScrollable\(\[this\.searchFilterScroller\]\)/);
  assert.match(body, /List\(\{ space: FILTER_HEADER_GAP, scroller: this\.searchFilterScroller \}\)/);
  assert.match(body, /\.height\(FILTER_MODAL_TITLE_HEIGHT \+ this\.searchAdvancedHeaderHeight\)/);
  assert.equal((body + method('SearchFilterQuickSearches')).match(/\b(?:List|Scroll)\(/g).length, 1);
  assert.doesNotMatch(body, /\.(contentStartOffset|fadingEdge|linearGradientBlur)\(/);
  assert.doesNotMatch(method('SearchAdvancedTitleBar'), /searchFilterScroller|\.on(?:Did|Will)?Scroll\(/);
});

// Run the actual HDS configuration, including its builder and button callbacks.
function filterPage() {
  const constants = source.split('\n').filter(line =>
    /^const (FILTER_MODAL_TITLE_HEIGHT|FILTER_HEADER_GAP|TITLE_BAR_GRADIENT_BLUR_RADIUS):/.test(line));
  return vm.runInNewContext(stripTypeScriptTypes(`
    ${constants.join('\n')}
    new class {
      height = FILTER_MODAL_TITLE_HEIGHT;
      gap = FILTER_HEADER_GAP;
      valid = true;
      calls = [];
      canApplySearchFilters() { return this.valid; }
      titleBarIconSurfaceStyle() { return {}; }
      SearchAdvancedTitleBar() { this.calls.push('parameters'); }
      applySearchFiltersFromSheet() { this.calls.push('apply'); }
      closeSearchFilterSheet() { this.calls.push('close'); }
      ${method('searchFilterTitleOptions')}
    }();
  `), {
    $r: s => s, DividerShowType: { OFF: 'off' }, HdsScrollEffectType: { GRADIENT_BLUR: 'gradient' },
    IconStyleMode: { SMALL: 'closeIcon' }, TextStyleMode: { NORMAL: 'text' }, BlurStrategy: { ENABLE: 'enabled' },
    hdsMaterial: { MaterialType: { ADAPTIVE: 1 }, MaterialLevel: { ADAPTIVE: 1 } }
  });
}

test('the spatial gradient ends at the first card at rest and stays fixed throughout header resizing', () => {
  const page = filterPage();
  assert.equal(page.height, 64);
  for (const height of [108, 89, 56, 71, 108]) {
    page.searchAdvancedHeaderHeight = height;
    const { content, style } = page.searchFilterTitleOptions();
    assert.equal(content.title.mainTitle, '高级筛选');
    assert.equal(content.divider.showType, 'off');
    assert.equal(content.bottomBuilder.height, height);
    assert.equal(style.scrollEffectOpts.scrollEffectType, 'gradient');
    assert.equal(style.scrollEffectOpts.enableScrollEffect, false);
    const mask = style.originalStyle.backgroundStyle;
    assert.ok(mask.blurRadius > 0);
    assert.ok(mask.maskExtraHeight > 0);
    assert.equal(mask.maskExtraHeight, page.gap);
  }
});

test('native sheet actions preserve validation and the separate apply and close behaviors', () => {
  const page = filterPage();
  page.valid = false;
  assert.equal(page.searchFilterTitleOptions().content.menu.value[0].content.isEnabled, false);
  page.valid = true;
  const { content } = page.searchFilterTitleOptions();
  content.bottomBuilder.builder();
  const [apply, close] = content.menu.value.map(i => i.content);
  assert.equal(apply.isEnabled, true);
  assert.equal(apply.label, '应用');
  assert.equal(close.label, '关闭');
  apply.action();
  close.action();
  assert.deepEqual([...page.calls], ['parameters', 'apply', 'close']);
});
