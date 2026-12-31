import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Keep builder arguments across edits, as ArkUI does. Replay just the control
// under test so rebuilding the entire sheet cannot hide a captured stale value.
const read = name => readFileSync(new URL('../entry/src/main/ets/' + name + '.ets', import.meta.url), 'utf8');
const index = read('pages/Index');
const backup = read('library/LibraryBackup');
function method(name) {
  const start = index.indexOf('  private ' + name + '(');
  assert.ok(start >= 0, name);
  return index.slice(start, index.indexOf('\n  }', start) + 4)
    .replace(/\b(?:Column|Row|Scroll)\(.*\) \{/g, '{')
    .replace(/}(\s*)\./g, '}$1container().');
}
const panels = ['ReaderLayoutPanel', 'ReaderTurningPanel', 'ReaderDisplayPanel', 'ReaderTunePanel', 'ReaderPresetsPanel'];
const methods = [
  'readReaderLayout', 'loadReaderSettings', 'normalizeReaderSettingValue', 'setReaderLayout', 'flushReaderLayout',
  'readerBookId', 'changeLayout', 'changeReaderMode', 'selectReaderMode', 'readerModeSelected', 'isReaderContainScaling',
  'saveReaderPreset', 'deleteReaderPreset', 'readerTapChoices', 'readerDoubleChoices', 'readerScreenRotationOptions',
  'readerDirectionOptions', 'readerPageScalingOptions', 'readerStartPositionOptions', 'readerSelectIndex', 'readerSelectValue',
  'setReaderScreenRotation', 'setReaderDirection', 'setReaderPageScaling', 'setReaderStartPosition',
  'toggleReaderFit', 'readerFitAction',
  'clearCurrentReaderCache', 'readerGalleryCacheDir', 'cancelReaderPrefetchWindow',
  'toggleReaderBoolean', 'toggleReaderCustomLightness', 'setReaderScreenLightness', 'readerOverlayMaskColor',
  'setReaderAutoTransferSeconds', 'ReaderSettingHeader', 'ReaderSelectSetting', 'ReaderSliderSetting', 'ReaderSwitchSetting',
  'setReaderBookMemory', 'ReaderSavedPreset', 'ReaderSpreadOptions', 'ReaderModeSetting', 'ReaderDirectionSetting',
  ...panels, 'ReaderSettingsPanel'
].map(method);
const script = stripTypeScriptTypes([
  read('constants/AppConstants').split('\n').filter(line => /^export const READER_/.test(line)).join('\n'),
  read('reader/ReaderLayout'), backup.slice(backup.indexOf('function checkedSetting('), backup.indexOf('export function parseLibraryBackup(')),
  'class Page {', ...methods, '}', '({ Page, validatedLayout, validReaderLayout })'
].join('\n').replace(/^export /gm, ''));

function fixture(store = new Map()) {
  const fields = new Map(), pills = new Map(), nodes = [], groups = new Map();
  let section = 0, replay = false;
  function node(kind, input) {
    const attributes = { kind, input, section };
    nodes.push(attributes);
    const chain = new Proxy({}, { get: (_, prop) => (...args) => {
      attributes[prop] = args.length === 1 ? args[0] : args;
      return chain;
    } });
    return chain;
  }
  const controls = Object.fromEntries(['Text', 'TextInput', 'Button', 'Slider', 'Toggle', 'Select', 'container']
    .map(name => [name, input => node(name, input)]));
  const { Page, validatedLayout, validReaderLayout } = vm.runInNewContext(script, {
    clearFinePages() {},
    ...controls, ForEach: (items, render) => items.forEach(render), $r: v => v, listItemTransition: () => 1,
    SliderChangeMode: { Begin: 'begin' }, SliderInteraction: { SLIDE_AND_CLICK_UP: 'release' },
    ScrollDirection: {}, BarState: {}, Alignment: {}, TextOverflow: {}, TransitionEffect: { OPACITY: { animation: () => 1 } },
    EdgeEffect: {}, HorizontalAlign: {}, Curve: {}, FontWeight: {}, ButtonStyleMode: {}, SliderStyle: {}, ToggleType: {},
    IMMERSIVE_INLINE_MATERIAL: 1, IMMERSIVE_MENU_MATERIAL: 1, IMMERSIVE_CONTROL_MATERIAL: 1,
    clampNumber: (v, lo, hi) => Math.max(lo, Math.min(v, hi)), setTimeout: () => 1, clearTimeout() {}
  });
  const get = (key, fallback) => store.get(key) ?? fallback;
  const page = Object.assign(new Page(), {
    siteMode: 'e', nativeDetail: { gid: 10, pages: 20 }, nativeViewMode: 'reader', offlineReaderActive: false,
    readerTotalPageCount() { return this.nativeDetail.pages; },
    readString: get, readBoolean: get, readNumber: get, readerPresetName: '',
    writeValue(key, v) { if (page.fail) return false; store.set(key, v); return true; },
    ReaderPill(label, active, run) {
      assert.ok(!pills.has(label), 'Duplicate preset: ' + label);
      pills.set(label, { active, run, section });
    },
    ReaderPresetStrip() { assert.fail('The shortcut strip belongs to the toolbar'); },
    readerCacheStatus: '', toast() {}, animateReaderControls: fn => fn(),
    rebuildReaderPageDataSource() {}, applyReaderWindowState() {}
  });
  const visited = [];
  for (const panel of panels) {
    page[panel] = () => {
      visited.push(panel);
      Page.prototype[panel].call(page);
    };
  }
  for (const name of ['ReaderSelectSetting', 'ReaderSliderSetting', 'ReaderSwitchSetting', 'ReaderSettingHeader']) {
    page[name] = (...args) => {
      if (name === 'ReaderSettingHeader' && replay) {
        return Page.prototype.ReaderSettingHeader.apply(page, args);
      }
      assert.ok(!fields.has(args[0]), 'Duplicate field: ' + args[0]);
      groups.set(args[0], section);
      fields.set(args[0], () => {
        nodes.length = 0;
        replay = true;
        try { Page.prototype[name].apply(page, args); } finally { replay = false; }
        const control = nodes.find(n => ['Toggle', 'Select', 'Slider'].includes(n.kind));
        const labels = nodes.filter(n => n.kind === 'Text').map(n => n.input);
        return { ...control, header: labels.at(-1), labels };
      });
    };
  }
  function render() {
    nodes.length = 0;
    fields.clear();
    pills.clear();
    groups.clear();
    for (section = 0; section < panels.length; section++) {
      visited.length = 0;
      page.ReaderSettingsPanel(section);
      assert.deepEqual(visited, [panels[section]], 'Only the selected panel should render');
    }
    return nodes.filter(n => n.kind === 'Button');
  }
  page.loadReaderSettings();
  render();
  return { page, store, pills, groups, render, field: name => fields.get(name)?.(), validatedLayout, validReaderLayout };
}

test('each setting belongs to one panel and app preferences and toolbar actions stay out of the sheet', () => {
  const { field, groups, page, render } = fixture();
  page.readerVolumePage = true;
  field('自定义阅读亮度').onChange(true);
  const buttons = render();
  assert.deepEqual(buttons.filter(b => b.input === '清理阅读缓存').map(b => b.section), [3]);
  assert.deepEqual(buttons.filter(b => b.input === '保存预设').map(b => b.section), [4]);
  const sections = [
    ['阅读模式', '阅读方向', '翻页间距', '页面缩放'],
    ['边缘单击', '每侧翻页区', '双击页面', '自动翻页间隔'],
    ['屏幕方向', '阅读全屏', '保持亮屏', '自定义阅读亮度', '阅读亮度', '显示时钟', '显示进度', '显示电量', '隐藏翻译和精翻按钮'],
    ['自动裁切黑白边', 'Core Vision 超分辨率', 'SDR 转 HDR', '图片亮度', '对比度', '曝光', '锐化', '预载缓存', '阅读原图'],
    ['按书记忆阅读设置']
  ];
  sections.forEach((labels, i) => {
    for (const label of labels) assert.equal(groups.get(label), i, label);
  });
  for (const offline of [false, true]) {
    page.offlineReaderActive = offline;
    render();
    for (const label of ['音量键翻页', '反转音量键', '拖动进度时预览缩略图', '离线阅读时继续上次进度', '读完自动打开下一本离线书',
      '连续滚动条漫', '自适应双页', '自动翻页']) {
      assert.ok(!groups.has(label), label);
    }
  }
});

test('hiding both translation controls unmounts the floating hit target without changing translations or book layouts', () => {
  const original = JSON.stringify({ ...fixture().page.readerLayout, tapSize:38 });
  const store = new Map([['reader_default_layout', original],['gallery_show_clock',false]]);
  const {page,field} = fixture(store);
  const label = '隐藏翻译和精翻按钮';
  const width = method('NativeReaderFullscreen').match(/floatingControlWidth:\s*([^,\n]+),/)[1];
  const floatingWidth = vm.runInNewContext('(function() { return ' + width + '; })');
  assert.match(read('pages/reader/ReaderPage'),
    /if \(this\.floatingControlWidth > 0\) \{\s*ReaderFloatingMaterial\(\{ content: this\.floatingContent \}\)/);
  assert.equal(page.readerLayout.tapSize,38);
  assert.equal(field(label).input.isOn,false);
  assert.equal(floatingWidth.call(page),120);
  page.mangaEnabled = true;
  assert.equal(floatingWidth.call(page),68);
  field(label).onChange(true);
  assert.equal(field(label).input.isOn,true);
  assert.equal(floatingWidth.call(page),0);
  assert.equal(page.mangaEnabled,true);
  page.mangaEnabled=false;
  assert.equal(floatingWidth.call(page),0);
  assert.equal(store.get('reader_default_layout'),original);
  const reopened = fixture(store);
  assert.equal(reopened.field('显示时钟').input.isOn,false);
  assert.equal(reopened.field(label).input.isOn,true);
  assert.equal(floatingWidth.call(reopened.page),0);
  reopened.field(label).onChange(false);
  assert.equal(floatingWidth.call(reopened.page),120);
  assert.equal(fixture(store).field(label).input.isOn,false);
});

test('mode selector keeps single, spread and strip exclusive and preserves spread preferences', () => {
  const { field, page, render } = fixture();
  const mode = field('阅读模式');
  assert.equal(mode.selected, 0);
  assert.deepEqual(Array.from(mode.input, option => option.value), ['单页', '双页', '条漫']);
  assert.equal(field('阅读方向').input.length, 3);
  const spreadOptions = ['封面独立显示', '双页错开一页'];
  for (const key of spreadOptions) assert.equal(field(key), undefined);
  mode.onSelect(1);
  assert.equal(field('阅读模式').selected, 1);
  render();
  assert.equal(field('阅读方向').input.length, 2);
  field('阅读方向').onSelect(2);
  assert.equal(page.readerLayout.dual, true);
  for (const key of spreadOptions) field(key).onChange(true);
  mode.onSelect(2);
  assert.equal(field('阅读模式').selected, 2);
  assert.equal(page.readerLayout.dual, false);
  assert.equal(page.readerLayout.continuous, true);
  render();
  for (const key of [...spreadOptions, '阅读方向', '页面缩放']) assert.equal(field(key), undefined);
  assert.ok(field('条漫默认缩放'));
  mode.onSelect(1);
  render();
  for (const key of spreadOptions) assert.equal(field(key).input.isOn, true);
  mode.onSelect(0);
  render();
  assert.equal(field('阅读模式').selected, 0);
  assert.equal(page.readerLayout.dual, false);
  assert.equal(page.readerLayout.continuous, false);
  assert.equal(field('阅读方向').input.length, 3);
});

test('auto page interval is shown only when another page or offline book can follow', () => {
  const { field, page, render } = fixture();
  field('自动翻页间隔').onChange(27, 'end');
  for (const [pages, offline, next, visible] of [
    [1, false, false, false], [1, false, true, false], [1, true, false, false],
    [1, true, true, true], [2, true, false, true], [2, false, false, true]
  ]) {
    page.nativeDetail.pages = pages;
    page.offlineReaderActive = offline;
    page.readerAutoNextBook = next;
    render();
    assert.equal(field('自动翻页'), undefined);
    assert.equal(field('自动翻页间隔')?.input.value, visible ? 27 : undefined);
  }
});

test('the open panel follows direction, zoom, rotation, corner and gesture selections without remounting', () => {
  const { page, field, render } = fixture();
  for (const [label, selection] of [['屏幕方向', 2], ['阅读方向', 0], ['页面缩放', 4], ['双击页面', 3], ['边缘单击', 2]]) {
    field(label).onSelect(selection);
    const item = field(label);
    assert.equal(item.selected, selection);
    assert.equal(item.value, item.input[selection].value);
    assert.deepEqual(item.labels, [label], 'Only the native Select should display its value');
    for (const invalid of [-1, 100, NaN, 1.2]) item.onSelect(invalid);
    assert.equal(field(label).selected, selection);
  }
  render();
  field('起始位置').onSelect(2);
  assert.equal(field('起始位置').value, '左下');
  page.selectReaderMode(0);
  assert.equal(field('阅读方向').selected, 1);
});

test('a touch down when starting a vertical scroll cannot commit settings, taps and horizontal drags still work', () => {
  const { field, render } = fixture();
  field('自定义阅读亮度').onChange(true);
  field('页面缩放').onSelect(4);
  render();
  for (const key of ['图片亮度', '对比度', '曝光', '锐化', '固定缩放', '每侧翻页区', '自动翻页间隔', '阅读亮度', '条漫默认缩放']) {
    if (key === '条漫默认缩放') {
      field('阅读模式').onSelect(2);
      render();
    }
    const item = field(key);
    assert.equal(item.sliderInteractionMode, 'release', key);
    const { value, max, min } = item.input;
    item.onChange(max, 'begin');
    assert.equal(field(key).input.value, value, key);
    item.onChange(max, 'click');
    assert.equal(field(key).input.value, max, key);
    item.onChange(min, 'moving');
    assert.equal(field(key).input.value, min, key);
  }
});

test('slider thumb, label and tooltip follow changes, including the original 0–200 reading dimmer range', () => {
  const { field, page, render, store } = fixture();
  assert.equal(field('阅读亮度'), undefined);
  field('自定义阅读亮度').onChange(true);
  render();
  for (const [name, next, display] of [['每侧翻页区', 36, '36%'], ['自动翻页间隔', 12, '12 秒'],
    ['阅读亮度', 123, '61.5%'], ['阅读亮度', 200, '100%']]) {
    const old = field(name);
    old.onChange(next, 'begin');
    assert.equal(field(name).input.value, old.input.value);
    old.onChange(next, 'moving');
    assert.equal(field(name).input.value, next);
    assert.equal(field(name).header, display);
    assert.equal(field(name).showTips[1], display);
  }
  assert.equal(page.readerOverlayMaskColor(), '#00000000');
  assert.equal(fixture(store).field('阅读亮度').input.value, 200);
  field('边缘单击').onSelect(4);
  render();
  assert.equal(field('每侧翻页区'), undefined);
});

test('the quick fit action restores the selected width, height or percentage without leaking into another book', () => {
  for (const [index, label] of [[0, '铺满屏幕'], [1, '适应宽度'], [2, '适应高度'], [4, '恢复 240%']]) {
    const { page, field, render } = fixture();
    field('页面缩放').onSelect(index);
    render();
    if (index === 4) field('固定缩放').onChange(240, 'end');
    assert.equal(page.readerFitAction(), '适应屏幕');
    page.toggleReaderFit();
    assert.equal(page.readerPageScaling, '3');
    assert.equal(page.readerFitAction(), label);
    page.toggleReaderFit();
    assert.equal(page.readerPageScaling, String(index));
    if (index === 4) assert.equal(page.readerLayout.fixedScale, 240);
    page.toggleReaderFit();
    page.setReaderLayout(page.readReaderLayout(false), false);
    assert.equal(page.readerFitAction(), '铺满屏幕');
  }
});

test('new reader layouts start unfiltered, while saved adjustments survive fill and fit', () => {
  const { page, field, store } = fixture();
  assert.equal(field('页面缩放').value, '适应屏幕');
  for (const index of [0, 1, 2, 3, 0]) {
    page.selectReaderMode(index);
    for (const key of ['sharpness', 'brightness', 'contrast', 'exposure']) assert.equal(page.readerLayout[key], 0);
    for (const key of ['hdr', 'superResolution', 'crop']) assert.equal(page.readerLayout[key], false);
  }
  field('锐化').onChange(90, 'end');
  page.toggleReaderFit();
  assert.equal(field('页面缩放').value, '铺满屏幕');
  page.flushReaderLayout();
  const reopened = fixture(store);
  assert.equal(reopened.field('页面缩放').value, '铺满屏幕');
  reopened.page.toggleReaderFit();
  assert.equal(reopened.field('页面缩放').value, '适应屏幕');
  assert.equal(reopened.field('锐化').input.value, 90);
  assert.equal(fixture(new Map([['page_scaling', '0']])).field('页面缩放').value, '铺满屏幕');
});

test('the online clear button invalidates preloads and targets only the active gallery cache', () => {
  const { page, render } = fixture();
  const actions = [];
  Object.assign(page, {
    readerCacheRoot: () => '/cache/reader', readerCacheEpoch: 2, readerPageSourceGeneration: 3, resetMangaPage() {},
    readerPreloader: { clear: () => actions.push('cancel') }, readerLoadedPreviewPages: new Set(),
    readerPreviewPageInFlight: new Map(), readerPageInFlight: new Map(), readerImageInFlight: new Map(),
    readerPageRetrySkipKeys: new Map(), readerPageCache: new Map(), readerImageCache: new Map([['page', 'cached']]),
    readerDisplayImageUrl: 'file:///cache/reader/e-10/page.jpg',
    removePathRecursive: path => actions.push(path),
    rebuildReaderPageDataSource: force => actions.push(force), toast: text => actions.push(text)
  });
  render().find(button => button.input === '清理阅读缓存').onClick();
  assert.deepEqual(actions, ['cancel', '/cache/reader/e-10', true, '阅读器缓存已清理']);
  assert.equal(page.readerCacheEpoch, 3);
  assert.equal(page.readerPageSourceGeneration, 4);
  assert.equal(page.readerImageCache.size, 0);
  assert.equal(page.readerDisplayImageUrl, '');
  page.offlineReaderActive = true;
  assert.ok(!render().some(button => button.input === '清理阅读缓存'));
});

test('offline, continuous and zoom modes offer only applicable settings', () => {
  const { page, field, render } = fixture();
  const next = '读完自动打开下一本离线书';
  assert.equal(field(next), undefined);
  assert.ok(field('阅读原图'));
  assert.ok(render().some(button => button.input === '清理阅读缓存'));
  assert.equal(field('起始位置'), undefined);
  field('页面缩放').onSelect(4);
  render();
  assert.ok(field('起始位置'));
  field('固定缩放').onChange(95, 'end');
  render();
  assert.equal(field('起始位置'), undefined);
  field('阅读模式').onSelect(2);
  page.offlineReaderActive = true;
  assert.ok(!render().some(button => button.input === '清理阅读缓存'));
  assert.equal(field(next), undefined);
  for (const key of ['阅读原图', '预载缓存', '固定缩放', '起始位置', '阅读方向', '页面缩放']) {
    assert.equal(field(key), undefined, key);
  }
  field('条漫默认缩放').onChange(175, 'moving');
  assert.equal(field('条漫默认缩放').header, '175%');
  field('条漫默认缩放').onChange(100, 'moving');
  assert.equal(field('条漫默认缩放').header, '适应宽度');
});

test('book scope restores its own layout, including pending edits and the live switch state', () => {
  const { field, page, store } = fixture();
  const scope = field('按书记忆阅读设置');
  assert.equal(field('按书记忆阅读设置').input.isOn, false);
  field('阅读方向').onSelect(0);
  scope.onChange(true);
  assert.equal(field('按书记忆阅读设置').input.isOn, true);
  field('阅读方向').onSelect(2);
  scope.onChange(false);
  assert.equal(field('阅读方向').selected, 0);
  assert.equal(JSON.parse(store.get('reader_layout_e-10')).direction, '2');
  assert.equal(JSON.parse(store.get('reader_default_layout')).direction, '0');
  scope.onChange(true);
  assert.equal(field('阅读方向').selected, 2);
  page.fail = true;
  scope.onChange(false);
  assert.equal(field('按书记忆阅读设置').input.isOn, true);
});

test('crop alone enables reset and resetting image adjustments preserves reading brightness', () => {
  const { field, render, pills } = fixture();
  field('自定义阅读亮度').onChange(true);
  render();
  field('阅读亮度').onChange(130, 'end');
  assert.ok(!pills.has('重置图像调节'));
  field('自动裁切黑白边').onChange(true);
  render();
  assert.equal(pills.get('重置图像调节').section, 3);
  pills.get('重置图像调节').run();
  assert.equal(field('自动裁切黑白边').input.isOn, false);
  assert.equal(field('阅读亮度').input.value, 130);
  render();
  assert.ok(!pills.has('重置图像调节'));
});

test('image tuning sliders and switches follow the shared control getters on reset', () => {
  const { field, render, pills } = fixture();
  field('曝光').onChange(-80, 'moving');
  field('锐化').onChange(40, 'end');
  field('SDR 转 HDR').onChange(true);
  assert.equal(field('曝光').header, '-0.8 EV');
  assert.equal(field('锐化').showTips[1], '40');
  render();
  pills.get('重置图像调节').run();
  assert.equal(field('曝光').header, '0.0 EV');
  assert.equal(field('锐化').input.value, 0);
  assert.equal(field('SDR 转 HDR').input.isOn, false);
});

test('switching to strip and back restores vertical single paging after backup and restart', () => {
  const { page, field, validatedLayout, validReaderLayout, store } = fixture();
  field('阅读方向').onSelect(2);
  field('阅读模式').onSelect(2);
  const layout = validatedLayout(page.readerLayout);
  assert.equal(validReaderLayout(layout), true);
  store.set('reader_default_layout', JSON.stringify(layout));
  const reopened = fixture(store);
  reopened.field('阅读模式').onSelect(0);
  assert.equal(reopened.page.readerDirection, '2');
  assert.equal(reopened.page.readerLayout.continuous, false);
  reopened.field('阅读模式').onSelect(1);
  assert.equal(reopened.page.readerDirection, '1');
});

test('same-name updates survive restart, apply the new snapshot and cannot be deleted by tapping the name', () => {
  const { page, render, field, store } = fixture();
  let dismissed = 0;
  page.getUIContext = () => ({ getFocusController: () => ({ clearFocus() { dismissed++; } }) });
  for (const name of ['一', '二', ' 一 ']) {
    if (name === ' 一 ') field('阅读方向').onSelect(0);
    page.readerPresetName = name;
    const save = render().find(button => button.input === (name === ' 一 ' ? '更新预设' : '保存预设'));
    save.onClick();
  }
  assert.equal(dismissed, 3);
  assert.deepEqual(JSON.parse(store.get('reader_presets')).map(row => row.name), ['一', '二']);
  const reopened = fixture(store);
  const buttons = reopened.render();
  assert.deepEqual([...reopened.pills.keys()], ['一', '二']);
  assert.deepEqual(buttons.filter(b => b.input === '删除').map(b => b.accessibilityText), ['删除预设 一', '删除预设 二']);
  assert.equal(reopened.pills.get('一').section, 4);
  reopened.pills.get('一').run();
  assert.equal(reopened.field('阅读方向').selected, 0);
  assert.equal(reopened.pills.get('一').active(), true);
  reopened.field('阅读方向').onSelect(1);
  assert.equal(reopened.pills.get('一').active(), false);
  assert.equal(reopened.page.readerPresets[0].layout.direction, '0');
  const remove = buttons.find(button => button.accessibilityText === '删除预设 一');
  assert.equal(remove.input, '删除');
  reopened.page.fail = true;
  remove.onClick();
  assert.equal(reopened.page.readerPresets.length, 2);
  reopened.page.fail = false;
  remove.onClick();
  assert.equal(fixture(store).page.readerPresets[0].name, '二');
});
