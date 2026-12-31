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

test('image search keeps the native switch proportions and expands only the touch target', () => {
  const row = method('ManagementSwitchSetting');
  const toggle = row.slice(row.indexOf('Toggle('), row.indexOf('.onChange('));
  assert.match(toggle, /ToggleType\.Switch/);
  assert.match(toggle, /\.responseRegion\(.*height: 48/);
  assert.doesNotMatch(toggle, /\.(?:width|height|scale|size)\(/);
  assert.equal(method('ImageSearchSection').match(/this\.ManagementSwitchSetting\(/g).length, 3);
  assert.match(method('SettingsSwitchItem'), /this\.ManagementSwitchSetting\(/);
});

test('download preferences use the same padded card switch as the rest of settings', () => {
  const group = method('MyDownloadSettingsCard');
  for (const label of ['显示书架阅读进度', '新版复用相同页面']) {
    assert.ok(group.includes("this.SettingsSwitchItem('" + label + "'"));
  }
  assert.match(method('SettingsSwitchItem'), /ManagementSwitchSetting\(title, description, value, onChange, true\)/);
});

test('reader preferences have a single three-way mode control and cross-book switches stay in the app', () => {
  const rows = new Map(), writes = new Map();
  const page = vm.runInNewContext(stripTypeScriptTypes(`
    new class {
      readerLayout = { continuous: false, dual: false, cover: false, offset: false };
      readerVolumePage = false;
      writeValue(key, value) { writes.set(key, value); return true; }
      SettingsSwitchItem(title, description, value, action) { rows.set(title, { value, action }); }
      ReaderSwitchSetting(title, value, enabled, action) { rows.set(title, { value, action }); }
      ReaderSelectSetting(title, options, value, action, card) { rows.set(title, { options, value, action, card }); }
      changeReaderMode(mode) { this.readerLayout.dual = mode === 1; this.readerLayout.continuous = mode === 2; }
      changeLayout(change) { change(this.readerLayout); }
      ${method('ReaderModeSetting')}
      ${method('ReaderLibraryPreferences')}
      ${method('ReaderSpreadOptions')}
    }()
  `), { rows, writes });
  page.ReaderModeSetting('默认阅读模式', true);
  page.ReaderModeSetting('阅读模式');
  page.ReaderSpreadOptions();
  assert.ok(!rows.has('封面独立显示'));
  const app = rows.get('默认阅读模式'), reader = rows.get('阅读模式');
  assert.equal(app.card, true);
  assert.equal(reader.card, false);
  assert.deepEqual(Array.from(reader.options, item => item.value), ['单页', '双页', '条漫']);
  assert.equal(reader.value(), 0);
  app.action(2);
  assert.equal(reader.value(), 2);
  reader.action(1);
  assert.equal(app.value(), 1);
  page.ReaderSpreadOptions();
  rows.get('双页错开一页').action(true);
  assert.equal(page.readerLayout.offset, true);
  rows.clear();
  page.ReaderLibraryPreferences();
  assert.ok(!rows.has('反转音量键'));
  page.readerVolumePage = true;
  page.ReaderLibraryPreferences();
  assert.ok(rows.has('反转音量键'));
  for (const [label, key] of [['离线阅读时继续上次进度', 'resume_local_books'],
    ['读完自动打开下一本离线书', 'reader_auto_next_book'], ['拖动进度时预览缩略图', 'reader_seek_preview']]) {
    rows.get(label).action(true);
    assert.equal(writes.get(key), true);
    assert.equal(rows.get(label).value(), true);
  }
  assert.match(method('LibraryPreferences'), /this\.ReaderLibraryPreferences\(\)/);
  for (const label of rows.keys()) assert.equal(source.split("'" + label + "'").length, 2, label);
});

test('reader setting categories stay above the scroll area and keep native material and animation', () => {
  const sheet = method('ReadingOptionsSheet');
  assert.match(sheet, /SegmentButton\(/);
  assert.match(sheet, /selectedIndexes: \$readerSettingsSelection/);
  assert.match(sheet, /enableStateAnimation: true/);
  assert.match(sheet, /this\.ReaderSettingsPanel\(section\)/);
  assert.doesNotMatch(sheet, /Scroll\(/);
  const options = source.split('private readerSettingsTabs:')[1].split('});')[0];
  assert.match(options, /backgroundSystemMaterial: IMMERSIVE_SEGMENT_MATERIAL/);
  const panel = method('ReaderSettingsPanel');
  assert.ok(panel.includes('Scroll()'));
  assert.ok(panel.includes('TransitionEffect.OPACITY.animation'));
  assert.ok(!method('ReaderSelectSetting').includes('ReaderSettingHeader('));
  assert.ok(!method('ReaderPresetsPanel').includes('ReaderPresetStrip('));
});

test('reading layout selectors and library tools use flat interactive materials in sheets', () => {
  const materials = readFileSync(new URL('../entry/src/main/ets/styles/ImmersiveMaterials.ets', import.meta.url), 'utf8');
  for (const name of ['IMMERSIVE_INLINE_MATERIAL', 'IMMERSIVE_INLINE_SELECTED_MATERIAL']) {
    const definition = materials.split('export const ' + name + ':')[1].split('});')[0];
    assert.match(definition, /applyShadow: false/);
    assert.match(definition, /interactive: true/);
    assert.ok(method('ReaderPill').includes(name));
  }
  for (const name of ['ReaderPill', 'ReaderSelectSetting']) {
    assert.match(method(name), /\.shadow\(\{ radius: 0 \}\)/);
    assert.match(method(name), /IMMERSIVE_INLINE_MATERIAL/);
  }
  assert.match(method('UtilityButton'), /buttonStyle: ButtonStyleMode\.NORMAL/);
  assert.match(method('UtilityButton'), /comp_background_tertiary/);
  assert.doesNotMatch(method('UtilityButton'), /Color\.Transparent|isImmersiveMaterialSupported/);
  assert.doesNotMatch(method('ImageSearchSection'), /isImmersiveMaterialSupported/);
  assert.match(method('ReaderPill'), /!inSheet && uiMaterial\.isImmersiveMaterialSupported/);
});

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
    'detailActionSheetVisible', 'readerPageSheet', 'readerSettingsVisible',
    'searchFilterSheetVisible', 'updateDetailsVisible',
    'utilityVisible', 'watchedTagSheetVisible'
  ]);
  for (const [options] of bindings) {
    assert.match(options, /width: this\.bottomSheetWidth\(\)/);
    assert.match(options, /preferType: SheetType\.BOTTOM/);
    assert.match(options, /systemMaterial: IMMERSIVE_SHEET_MATERIAL/);
    assert.match(options, /dragBar: true/);
    assert.match(options, /enableFloatingDragBar: true/);
  }
});

test('sheet title callbacks delegate UI creation to compiled ArkUI builders', () => {
  // Inline Text(...) in a title callback survived SDK compilation as a plain
  // function call, so the first chained attribute crashed when opening the sheet.
  const bindings = [...source.matchAll(/\.bindSheet\(\$\$this\.(\w+),[\s\S]*?\n\s*\}\)/g)];
  for (const [options, name] of bindings) {
    if (name === 'searchFilterSheetVisible') continue;
    const title = options.match(/\btitle:\s*\(\): void => \{\s*this\.(\w+)\(\);\s*\}/);
    assert.ok(title, name + ' needs a dedicated title builder');
    assert.ok(source.includes('@Builder\n  private ' + title[1] + '('), title[1]);
    assert.match(method(title[1]), /\.padding\(SHEET_TITLE_PADDING\)/);
    if (name === 'utilityVisible') assert.match(method(title[1]), /Text\(this\.utilityTitle\(\)\)/);
  }
});

test('the reader page number stays in the fixed sheet title above the scrollable actions', () => {
  assert.match(method('ReaderPageActionsTitle'), /this\.readerMarkedPage \+ 1/);
  assert.doesNotMatch(method('ReaderPageActions'), /this\.readerMarkedPage/);
  assert.match(method('ReaderPageActions'), /Scroll\(\)[\s\S]*this\.ReaderPageActionButton/);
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
    $r: s => s, DividerShowType: { OFF: 'off' },
    HdsScrollEffectType: { GRADIENT_BLUR: 'gradient' },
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
    assert.equal(mask.backgroundColor, 'sys.color.comp_background_gray', 'keep scrolling cards behind the title tint');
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
