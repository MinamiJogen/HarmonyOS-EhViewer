import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

// Run after a DevEco debug build. Exercise the SDK-generated observers, with
// ArkUI calls recorded instead of drawing pixels or interacting with a phone.
const root = fileURLToPath(new URL('../entry/build/default/', import.meta.url));
const paths = globSync('cache/**/esmodule/debug/entry/src/main/ets/pages/Index.ts', { cwd: root });
assert.equal(paths.length, 1, 'Build the default debug HAP first');
const module = JSON.parse(execFileSync('unzip', ['-p', join(root, 'outputs/default/entry-default-signed.hap'),
  'module.json'], { encoding: 'utf8' })).module;
assert.equal(module.metadata.find(item => item.name === 'ohos.arkui.UIMaterial.state')?.value, 'enable');
const ets = dirname(dirname(join(root, paths[0])));
const read = name => readFileSync(join(ets, name + '.ts'), 'utf8');
const index = read('pages/Index');
const queue = read('download/DownloadQueueView');
const compiledMethod = (src, name) => {
  const start = src.indexOf('    private ' + name + '(');
  assert.notEqual(start, -1, name);
  return src.slice(start, src.indexOf('\n    }', start) + 6);
};
assert.match(index, /HdsNavigation\.bindToScrollable\(this\.activeNavigationScrollers\(\)\)/);
assert.match(index, /backgroundSystemMaterial: IMMERSIVE_DOWNLOAD_SEGMENT_MATERIAL/);
assert.match(index, /backgroundSystemMaterial: IMMERSIVE_RANKING_SEGMENT_MATERIAL/);
for (const key of ['contentTopInset', 'contentBottomInset']) {
  assert.ok(queue.includes('this.__' + key + '.reset(params.' + key + ')'));
}
for (const [method, widget] of [['DownloadedPage', 'Scroll'], ['ActivePage', 'List']]) {
  const body = compiledMethod(queue, method);
  assert.ok(body.includes(widget + '.contentStartOffset(this.contentTopInset)'));
  assert.ok(body.includes(widget + '.contentEndOffset(this.contentBottomInset + DOWNLOAD_BOTTOM_GAP)'));
}
// Scroll springs on short shelves by default. List needs the explicit opt-in.
for (const source of [queue, read('reader/translation/FineQueueView')]) {
  const active = compiledMethod(source, 'ActivePage');
  assert.match(active, /List\.edgeEffect\(EdgeEffect\.Spring, \{ alwaysEnabled: true \}\)/);
  assert.doesNotMatch(active, /List\.enableScrollInteraction\(false\)/);
}
console.log('PASS • HDS binding, download insets, segment materials and spring scrolling on short task lists');

// Start from current sources because incremental builds leave deleted components in the cache.
const sourceRoot = fileURLToPath(new URL('../entry/src/main/ets/', import.meta.url));
let scrollSurfaces = 0;
let bottomSheets = 0;
for (const file of globSync('**/*.ets', { cwd: sourceRoot })) {
  const ark = readFileSync(join(sourceRoot, file), 'utf8');
  const declarations = ark.match(/^\s*(?:Scroll|List|WaterFlow)\(/gm) ?? [];
  const sheetCount = ark.match(/\.bindSheet\(/g)?.length ?? 0;
  if (!declarations.length && !sheetCount) continue;
  const source = read(file.slice(0, -4));
  // Include bindings outside Index, such as library tools, replies and model licenses.
  const sheets = source.split('.bindSheet(').slice(1);
  assert.equal(sheets.length, sheetCount, file);
  for (const sheet of sheets) {
    const options = sheet.split('this.observeComponentCreation2(')[0];
    assert.match(options, /preferType: SheetType\.BOTTOM/, file);
    assert.match(options, /dragBar: true/, file);
    assert.match(options, /enableFloatingDragBar: true/, file);
    bottomSheets++;
  }
  let count = 0;
  for (const observer of source.split('this.observeComponentCreation2(')) {
    const component = observer.match(/\b(Scroll|List|WaterFlow)\.create\(/)?.[1];
    if (!component) continue;
    assert.ok(observer.includes(component + '.scrollBar(BarState.Off)'), file + ' ' + component);
    count++;
  }
  assert.equal(count, declarations.length, file);
  scrollSurfaces += count;
}
assert.ok(scrollSurfaces > 0);
console.log(`PASS • scroll indicators hidden on ${scrollSurfaces} native scroll surfaces`);
assert.ok(bottomSheets > 0);
console.log(`PASS • floating native handles on ${bottomSheets} bottom sheets`);

// A material shadow overrides Button.shadow and gets clipped by the floating TabBar.
const notice = compiledMethod(read('pages/reader/ReaderPage'), 'Notice');
const noticeMaterial = read('styles/ImmersiveMaterials').split('export const IMMERSIVE_READER_NOTICE_MATERIAL:')[1]?.split('});')[0];
assert.match(noticeMaterial, /applyShadow: false/);
assert.match(notice, /Button\.systemMaterial\(IMMERSIVE_READER_NOTICE_MATERIAL\)/);
assert.match(notice, /Button\.shadow\(\{ radius: 0 \}\)/);
const buttons = compiledMethod(index, 'ReaderTranslationButton');
for (const key of ['IMMERSIVE_SEARCH_CHIP_SELECTED_MATERIAL', 'IMMERSIVE_SEARCH_FIELD_MATERIAL']) {
  assert.match(read('styles/ImmersiveMaterials').split('export const ' + key + ':')[1]?.split('});')[0], /applyShadow: false/);
  assert.equal(buttons.split(key).length - 1, 2);
}
assert.equal(buttons.match(/Button\.shadow\(\{ radius: 0 \}\)/g)?.length, 2);
assert.equal(buttons.match(/Button\.accessibilityText\(/g)?.length, 2);
assert.match(buttons, /Image\.fillColor\(this\.fineEnabled\(\) \? Color\.White/);
assert.doesNotMatch(buttons, /Text\.create\('精翻'\)/);
assert.match(execFileSync('unzip', ['-Z1', join(root, 'outputs/default/entry-default-signed.hap')], { encoding: 'utf8' }),
  /^resources\/base\/media\/grok_mark\.svg$/m);
console.log('PASS • reader notices and translation buttons suppress shadows, Grok mark packaged');

for (const method of ['ReaderSliderSetting', 'ReaderSeekControl']) {
  assert.match(compiledMethod(index, method), /Slider\.sliderInteractionMode\(SliderInteraction\.SLIDE_AND_CLICK_UP\)/);
}
// A nested HDS stack may not be focusable when the reader opens or returns from its settings.
assert.doesNotMatch(compiledMethod(index, 'ReaderSwiperContent'), /requestFocus\(|focusReaderSurface\(/);
const handler = index.match(/Stack\.onKeyEvent\((\(event: KeyEvent\): boolean => this\.isReady[^;]+)\);/)?.[1];
assert.ok(handler);
const host = {
  isReady: true, fullScreenWebUrl: '', utilityVisible: false, updateDetailsVisible: false,
  hasActiveReaderPage() { return this.active; }, active: true, readerPhysicalKey: key => key.down
};
const routeKey = vm.runInNewContext(stripTypeScriptTypes(handler), host);
assert.equal(routeKey({ down: true }), true);
assert.equal(routeKey({ down: false }), false);
for (const [field, value] of Object.entries({
  active: false, isReady: false, fullScreenWebUrl: 'web', utilityVisible: true, updateDetailsVisible: true
})) {
  const original = host[field];
  host[field] = value;
  assert.equal(routeKey({ down: true }), false, field);
  host[field] = original;
}
console.log('PASS • reader slider release mode and scoped host keyboard routing');

const calls = new Map();
const widget = name => new Proxy({}, {
  get: (_, method) => (...args) => calls.set(name + '.' + method, args[0])
});
const get = key => {
  assert.ok(calls.has(key), key);
  return calls.get(key);
};
let supported = true;
const sandbox = {
  Button: widget('Button'), Row: widget('Row'), Column: widget('Column'), Toggle: widget('Toggle'),
  SymbolGlyph: widget('SymbolGlyph'), FlexAlign: { Center: 'center' },
  If: widget('If'), Text: widget('Text'), Context: widget('Context'),
  ToggleType: { Switch: 'switch' }, VerticalAlign: {}, HorizontalAlign: {}, Curve: {}, FontWeight: {},
  ButtonStyleMode: {}, ButtonType: {}, Color: { Transparent: 'transparent', White: 'white' },
  uiMaterial: { isImmersiveMaterialSupported: () => supported },
  IMMERSIVE_INLINE_MATERIAL: 'normal', IMMERSIVE_INLINE_SELECTED_MATERIAL: 'chosen',
  IMMERSIVE_SEARCH_MATERIAL: 'subtle', IMMERSIVE_SELECTED_MATERIAL: 'highlight',
  IMMERSIVE_CONTROL_MATERIAL: 'switchMaterial'
};
const extension = index.match(/function __Button__inlineAction\([\s\S]*?\n}/)?.[0];
assert.ok(extension, 'Button extension must survive compilation');
const ui = vm.runInNewContext(stripTypeScriptTypes(extension + '\n' + `
  new class {
    observeComponentCreation2(fn) { fn(1, true); this.redraw = fn; }
    ifElseBranchUpdateFunction(_, fn) { fn(); }
    action(primary) { __Button__inlineAction(primary); }
    ${compiledMethod(index, 'MyQuickEntry')}
    ${compiledMethod(index, 'ReaderToolbarButton')}
    ${compiledMethod(index, 'readerAutoTransferLabel')}
    ${compiledMethod(index, 'ReaderPageActionButton')}
    ${compiledMethod(index, 'ReaderPill')}
    ${compiledMethod(index, 'ManagementSwitchSetting')}
  }()
`), sandbox);
let selected = false;
ui.ReaderPill('双页', () => selected, () => { selected = true; });
const redrawPill = ui.redraw;
assert.equal(get('Button.systemMaterial'), 'normal');
get('Button.onClick')();
redrawPill(1, false);
assert.equal(get('Button.systemMaterial'), 'chosen');
assert.equal(get('Button.shadow').radius, 0);
for (supported of [true, false]) {
  for (const primary of [true, false]) {
    calls.clear();
    ui.action(primary);
    assert.notEqual(get('Button.backgroundColor'), 'transparent');
    if (primary) assert.equal(get('Button.backgroundColor'), '#A85474');
    calls.clear();
    ui.ReaderPill('保存', () => primary, () => {}, true);
    assert.notEqual(get('Button.backgroundColor'), 'transparent');
    assert.equal(get('Button.systemMaterial'), undefined);
    ui.ReaderPill('双页', () => primary, () => {});
    assert.equal(get('Button.backgroundColor') === 'transparent', supported);
    assert.equal(get('Button.systemMaterial'), primary ? 'chosen' : 'normal');
  }
}
console.log('PASS • reused reader preset button, secondary and primary actions with and without material support');

const actions = [];
ui.runMyActionWhenSignedIn = action => actions.push(action);
for (const [label, action] of [['收藏夹', 'favorites'], ['历史', 'history'], ['下载', 'downloads'], ['精翻', 'fine']]) {
  calls.clear();
  ui.MyQuickEntry(label, {}, action);
  assert.equal(get('Button.createWithChild').stateEffect, false);
  assert.equal(get('Button.backgroundColor'), 'transparent');
  assert.equal(get('Button.shadow').radius, 0);
  assert.equal(get('Button.accessibilityText'), label);
  get('Button.onClick')();
}
assert.deepEqual(actions, ['favorites', 'history', 'downloads', 'fine']);
for (const name of ['MyDrawerCard', 'SettingsSwitchItem', 'MyAccountCard', 'MyCacheSettingsCard',
  'MyDownloadSettingsCard', 'BookmarkSection']) {
  assert.ok(compiledMethod(index, name).includes('ListItem.hitTestBehavior(HitTestMode.None)'), name);
}
assert.equal(read('pages/settings/PrivacySettingsCard').match(/ListItem\.hitTestBehavior\(HitTestMode.None\)/g)?.length, 2);
for (const name of ['MyControlRow', 'SettingsActionItem']) {
  assert.ok(!compiledMethod(index, name).includes('HitTestMode.None'));
  assert.ok(compiledMethod(index, name).includes('ListItem.onClick('));
}
console.log('PASS • passive list rows and four transparent shortcuts keep child interactions');

ui.readerPageCommand = action => actions.push(action);
const sheet = compiledMethod(index, 'ReaderPageActions');
for (const [label, action] of [['保存至图库', 'gallery'], ['保存至文件', 'file']]) {
  calls.clear();
  assert.ok(sheet.split('\n').some(line => line.includes(label) && line.includes("'" + action + "'")));
  ui.ReaderPageActionButton(label, {}, action);
  assert.equal(get('Button.layoutWeight'), 1);
  assert.equal(get('Button.accessibilityText'), label);
  get('Button.onClick')();
  assert.equal(actions.at(-1), action);
}
assert.doesNotMatch(sheet, /在任意一页长按|另存为|点击回到这一页/);
assert.match(compiledMethod(index, 'NativeDetailReadButton'), /重新阅读[\s\S]*Button.backgroundColor\('#FFFFFF'\)[\s\S]*#E8C8D6/);
console.log('PASS • both page destinations are wired and the restart badge has its original fill and border');

// Keep the original observers mounted across a start, pause and end-of-book transition.
const toolbarObservers = [];
const observe = ui.observeComponentCreation2;
ui.observeComponentCreation2 = fn => { toolbarObservers.push(fn); fn(1, true); };
let atEnd = false;
ui.readerAutoTransferSeconds = 2;
ui.readerAutoTransferring = false;
ui.ReaderToolbarButton(() => ui.readerAutoTransferLabel(), () => ui.readerAutoTransferring ? 'pause' : 'play',
  () => { ui.readerAutoTransferring = !ui.readerAutoTransferring; },
  () => ui.readerAutoTransferring || !atEnd, () => ui.readerAutoTransferring);
assert.equal(get('Text.create'), '自动翻页');
get('Button.onClick')();
toolbarObservers.forEach(draw => draw(1, false));
assert.equal(get('Button.accessibilityText'), '暂停 · 2 秒');
assert.equal(get('Text.create'), get('Button.accessibilityText'));
assert.equal(get('SymbolGlyph.create'), 'pause');
assert.equal(get('Button.systemMaterial'), 'highlight');
get('Button.onClick')();
atEnd = true;
toolbarObservers.forEach(draw => draw(1, false));
assert.equal(get('Button.enabled'), false);
assert.equal(get('SymbolGlyph.create'), 'play');
assert.equal(get('Button.systemMaterial'), 'subtle');
ui.observeComponentCreation2 = observe;
console.log('PASS • live toolbar labels, symbols, material and availability after page changes');

for (const inCard of [false, true]) {
  calls.clear();
  let on = false;
  const changes = [];
  ui.ManagementSwitchSetting('相似图片', inCard ? '' : '搜索匹配范围', () => on, v => { on = v; changes.push(v); }, inCard);
  assert.equal(get('Toggle.create').isOn, false);
  assert.equal(get('Toggle.systemMaterial'), 'switchMaterial');
  assert.equal(get('Toggle.responseRegion').height, 48);
  assert.ok(!calls.has('Toggle.height') && !calls.has('Toggle.width'));
  get('Toggle.onChange')(true);
  ui.redraw(1, false);
  assert.equal(get('Toggle.create').isOn, true);
  get('Toggle.onChange')(true);
  assert.deepEqual(changes, [true]);
}
console.log('PASS • image search and settings switches keep native size, refresh state and ignore redundant events');

// Assert against the SDK observers, where a captured primitive would stay stale after a rollback.
const privacy = read('pages/settings/PrivacySettingsCard');
const filterSwitch = compiledMethod(index, 'FilterRuleRow');
const privacySwitch = compiledMethod(privacy, 'SwitchRow');
for (const row of [filterSwitch, privacySwitch]) {
  assert.doesNotMatch(row, /Toggle\.(?:height|width|size|scale)\(/);
  assert.match(row, /Toggle\.responseRegion\(\{[^}]*height: 48/);
}
assert.match(filterSwitch, /Toggle\.create\(\{[^}]*isOn: this\.currentFilterRule\(rule\)\.enabled/);
assert.match(privacySwitch, /Toggle\.create\(\{[^}]*isOn: this\.confirmedValue\(value\)/);
assert.match(privacySwitch, /Toggle\.enabled\(enabled\(\)\)/);
assert.match(compiledMethod(privacy, 'confirmedValue'), /this\.revision;/);
assert.match(compiledMethod(index, 'SettingsSectionForPage'), /revision: this\.privacySettingsRevision/);
console.log('PASS • gallery and privacy switches use native proportions and observe saved values');
