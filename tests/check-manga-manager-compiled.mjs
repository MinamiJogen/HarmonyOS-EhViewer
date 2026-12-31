// Run after assembling a default debug HAP. Repaint only the existing
// button observers, as ArkUI does when a different card's download ends.
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { fineNotices } from './fine-notice-fixture.mjs';

const root = fileURLToPath(new URL('../entry/build/default/', import.meta.url));
const paths = globSync('cache/**/esmodule/debug/entry/src/main/ets/reader/translation/MangaModelManager.ts',
  { cwd: root });
assert.equal(paths.length, 1, 'Build the default debug HAP first');
const source = readFileSync(join(root, paths[0]), 'utf8');
const index = readFileSync(join(root, paths[0], '../../../pages/Index.ts'), 'utf8');
// A second bindSheet on the same host hides the first sheet even when
// the tap callback correctly sets its visibility flag.
const sheetObservers = index.split('this.observeComponentCreation2(');
const sheetHost = flag => {
  const matches = sheetObservers.filter(part => part.includes('.bindSheet({ value: this.' + flag + ','));
  assert.equal(matches.length, 1, flag);
  assert.equal(matches[0].match(/\.bindSheet\(/g)?.length, 1, flag + ' must own its sheet host');
  return matches[0];
};
assert.match(sheetHost('updateDetailsVisible'), /this\.AppUpdateSheetContent\.call\(this\)/);
assert.doesNotMatch(index, /this\.(?:readerModelSheetVisible|modelSheetVisible)/);
const compiledBuilder = name => {
  const start = index.indexOf('    private ' + name + '(');
  assert.notEqual(start, -1, name);
  return index.slice(start, index.indexOf('\n    }', start));
};
const settings = compiledBuilder('SettingsSectionForPage');
assert.match(settings, /List\.create\(\{ space: 12, scroller: this\.settingsScroller \}\)/);
assert.match(settings, /List\.edgeEffect\(EdgeEffect\.Spring, \{ alwaysEnabled: true \}\)/);
assert.match(settings, /page === MY_PAGE_BLACKLIST[^}]*this\.BlacklistManagementSection\.bind/);
assert.match(settings, /page === MY_PAGE_TRANSLATION[^}]*this\.MangaModelContent\.bind/);
assert.match(compiledBuilder('BlacklistManagementSection'), /ListItemGroup\.create[\s\S]*ListItem\.create[\s\S]*this\.BlacklistRow\.bind/);
const services = compiledBuilder('MangaModelContent');
assert.match(services, /new FineServiceCard\([\s\S]*new MangaModelManager\(/);
assert.doesNotMatch(services, /\b(?:List|ListItem|Scroll)\.create/);
assert.match(index, /\.bindContentCover\(\{ value: this\.readerTranslationPageVisible,[\s\S]{1,380}this\.ReaderTranslationPage\.call/);
const readerPage = compiledBuilder('ReaderTranslationPage');
assert.match(readerPage, /this\.SettingsSectionForPage\.bind\(this\)\(MY_PAGE_TRANSLATION\)/);
assert.match(readerPage, /HdsNavigation\.bindToScrollable\(\[this\.settingsScroller\]\)/);
assert.match(source, /ListItemGroup\.bindSheet\(this\.license\.length > 0,[^}]*this\.LicenseSheet\.call/);
console.log('PASS • blacklist, translation and reader shortcut use the native settings list, with a separate model license sheet');
const methods = ['Action', 'DownloadProgress', 'ModelCard', 'proceed', 'confirmMobileData', 'confirmRemoval'].map(name => {
  const start = source.indexOf('    private ' + name + '(');
  assert.notEqual(start, -1, name);
  return source.slice(start, source.indexOf('\n    }', start) + 6);
});
const service = source.slice(source.indexOf('class FineServiceCard '));
const offline = source.slice(0, source.indexOf('class FineServiceCard '));
for (const [section, content] of [[service, 'ServiceControls'], [offline, 'ModelCard']]) {
  const render = section.slice(section.indexOf('    initialRender()'), section.indexOf('    rerender()'));
  assert.ok(render.includes('ListItemGroup.create({ style: ListItemGroupStyle.CARD })'));
  assert.match(render, /ListItemGroup\.width\('100%'\)/);
  assert.match(render, /ListItem\.create\([^\n]+style: ListItemStyle\.CARD[^\n]+\n\s*ListItem\.height\(undefined\)/);
  assert.ok(render.includes('this.' + content + '.bind(this)'));
  if (section === offline) assert.match(render, /this\.ModelHeader\.bind\(this\)/);
}
console.log('PASS • Grok and offline translation use peer native card groups with content-sized rows');
const serviceStart = service.indexOf('    private KeyButton(');
assert.notEqual(serviceStart, -1, 'FineServiceCard.KeyButton');
methods.push(service.slice(serviceStart, service.indexOf('    rerender()', serviceStart)));
const noop = () => {};
const widget = new Proxy({}, { get: () => noop });
const observers = new Map();
const textColors = new Map();
let label, enabled, text;
const Text = new Proxy({
  create: value => { text = value; },
  fontColor: value => { textColors.set(text, value); }
}, { get: (target, key) => target[key] ?? noop });
const Button = new Proxy({
  createWithLabel: value => { label = value; },
  enabled: value => { enabled = value; }
}, { get: (target, key) => target[key] ?? noop });
const input = new Map();
const TextInput = new Proxy({}, { get: (_, key) => value => input.set(key, value) });
const selector = new Map();
const Select = new Proxy({}, { get: (_, key) => value => selector.set(key, value) });
const inlineMaterial = {};
let introStatus, repaintIntro;
const ui = vm.runInNewContext(stripTypeScriptTypes(`
  new class {
    observeComponentCreation2(fn, type) {
      fn(1, true);
      if (type === Button) register(fn);
      if (type?.name === 'FineIntro') registerIntro(fn);
    }
    updateStateVarsOfChildByElmtId(_, props) { noteIntro(props); }
    ifElseBranchUpdateFunction(_, fn) { fn(); }
    ${methods.join('\n')}
  }
`), {
  register: fn => observers.set(label, fn), Button, Text, If: widget, Row: widget, Column: widget,
  TextInput, InputType: { Password: 'password' }, CopyOptions: { None: 'none' }, Select,
  Divider: widget,
  FineIntro: class { constructor(_owner, props) { this.status = props.status; } },
  ViewPU: { create: child => { introStatus = child.status; } },
  registerIntro: fn => { repaintIntro = () => fn(1, false); },
  noteIntro: props => { introStatus = props.status; },
  fineModelLabel: m => m.id + ' · $' + m.price + '/1M',
  IMMERSIVE_MENU_MATERIAL: {}, IMMERSIVE_INLINE_MATERIAL: inlineMaterial,
  ModelAction: { Download: 1 }, DialogButtonDirection: {}, IMMERSIVE_DIALOG_MATERIAL: {}, MANGA_MODELS: [],
  Progress: widget, ProgressType: {}, Color: {}, FontWeight: {}, HorizontalAlign: {},
  modelTitle: noop, modelDescription: noop
});
ui.installed = [];
const model = { id: 'hunyuan', title: '混元', size: '1.13 GB' };
ui.download = { modelId: model.id, active: true, cancellable: true };
ui.ModelCard(model);
ui.ModelCard({ id: 'plamo' });
const repaint = (name, expectedEnabled, expectedLabel = name) => {
  label = enabled = undefined;
  observers.get(name)(1, false);
  assert.equal(enabled, expectedEnabled, name);
  assert.equal(label, expectedLabel, name);
};
repaint('下载模型', false);
repaint('本地导入', false);
ui.download = { ...ui.download, paused: true };
repaint('暂停下载', true, '继续下载');
ui.download = { active: false };
repaint('下载模型', true);
repaint('本地导入', true);
ui.busy = true;
repaint('下载模型', false);
console.log('PASS • existing model buttons refresh on pause, cancellation and import');

// The native sheet and its alert buttons must not inherit the platform's blue emphasis.
const accent = source.match(/this\.accentColor = ['"](#[\da-fA-F]{6})['"]/u)?.[1];
assert.equal(accent, '#A85474');
const dialogs = [];
ui.getUIContext = () => ({ showAlertDialog: dialog => dialogs.push(dialog) });
Object.assign(ui, { accentColor: accent, busy: false, context: {}, selected: model.id, installed: [model.id] });
ui.ModelCard(model);
ui.download = { active: false, modelId: 'plamo', message: '下载失败' };
ui.ModelCard({ id: 'plamo' });
for (const title of ['使用中', '查看许可与使用限制', '下载失败']) {
  assert.equal(textColors.get(title), accent, title);
}
ui.proceed(model, 1);
ui.confirmRemoval(model);
ui.download = { active: true, modelId: model.id, waitingWifiTaskId: '1' };
ui.confirmMobileData(model);
assert.equal(dialogs.length, 3);
for (const dialog of dialogs) {
  for (const button of dialog.buttons) assert.equal(button.fontColor, accent, button.value);
}
console.log('PASS • model labels, notices, licence links and dialog actions use the app pink');

// The async credential metadata lookup finishes after the first paint.
Object.assign(ui, { configured: false, pending: true, editing: false, choices: [], choice: -1, checking: false });
ui.ServiceControls();
assert.equal(introStatus, '处理中…');
repaint('添加 API Key', false);
ui.pending = false;
repaintIntro();
assert.equal(introStatus, '未配置');
ui.configured = true;
repaintIntro();
assert.equal(introStatus, '已配置');
repaint('添加 API Key', true, '更换密钥');
ui.editing = true;
ui.ServiceControls();
assert.equal(input.get('type'), 'password');
assert.equal(input.get('showPasswordIcon'), false);
assert.equal(input.get('enableAutoFill'), false);
assert.equal(input.get('enablePreviewText'), false);
assert.equal(input.get('copyOption'), 'none');
assert.equal(input.get('create').text, undefined);
repaint('保存', false);
ui.choices = [{id:'grok-4.7',price:6}, {id:'grok-4.3',price:1.25}];
ui.choice = 0;
ui.ServiceControls();
repaint('保存', true);
assert.deepEqual(Array.from(selector.get('create'), row => row.value), ['grok-4.7 · $6/1M', 'grok-4.3 · $1.25/1M']);
assert.equal(selector.get('value'), 'grok-4.7 · $6/1M');
assert.equal(selector.get('systemMaterial'), inlineMaterial);
assert.equal(selector.get('shadow').radius, 0);
assert.ok(selector.get('selectedOptionFontColor').id > 0);
assert.notEqual(selector.get('selectedOptionFontColor').id, selector.get('fontColor').id);
assert.equal(selector.get('selectedOptionBgColor'), 'rgba(200,107,140,0.18)');
assert.ok(selector.get('fontColor').id > 0);
assert.equal(selector.get('fontColor').id, selector.get('optionFontColor').id);
let chosen = -1;
ui.selectModel = index => { chosen = index; };
selector.get('onSelect')(1);
assert.equal(chosen, 1);
ui.pending = true;
repaint('保存', false);
repaint('取消', false);
console.log('PASS • key controls repaint after credential lookup and keep the password field empty and masked');

// Exercise the same generated builders for the service card, direct uploads,
// public links and local reuse. Record layout order and click handlers.
{
  const sibling = name => readFileSync(join(root, paths[0], '../' + name + '.ts'), 'utf8');
  const intro = sibling('FineIntro');
  const dialog = sibling('FineConfirmDialog');
  const log = [];
  const widgets = {};
  for (const type of ['Column','Row','If','Image','SymbolGlyph','Text','Scroll','Button']) {
    widgets[type] = new Proxy({}, {get: (_,op) => value => log.push([type + '.' + op, value])});
  }
  const emitted = op => log.filter(item => item[0] === op).map(item => item[1]);
  const excerpt = intro.slice(intro.indexOf('    private Notice('), intro.indexOf('    rerender('));
  const code = 'class FineIntro {\nconstructor(parent, props){ Object.assign(this,parent,props); }\n' +
    excerpt + '\n}\n' + dialog.slice(dialog.indexOf('function FineDialogAction(')).replace(/^export /gm,'') +
    '\n;({FineIntro, FineConfirmPanel})';
  const { FineIntro, FineConfirmPanel } = vm.runInNewContext(stripTypeScriptTypes(code), {
    ...widgets, ...fineNotices, ViewPU: { create: view => view.initialRender() },
    VerticalAlign:{}, HorizontalAlign:{}, ImageFit:{}, TextAlign:{ Start:'left' }, FontWeight:{},
    LineBreakStrategy:{}, BarState:{}, ButtonType:{}, ButtonStyleMode:{}, Color:{}
  });
  const view = {
    observeComponentCreation2: fn => fn(1,true),
    ifElseBranchUpdateFunction: (_,fn) => fn()
  };
  const rows = [fineNotices.FINE_STABILITY_NOTICE, fineNotices.FINE_USAGE_NOTICE,
    fineNotices.FINE_CONTENT_NOTICE, fineNotices.FINE_QUEUE_NOTICE];
  assert.match(intro,/Image\.create\(/);
  assert.equal(fineNotices.FINE_SERVICE_NAME,'Grok 画廊精翻 Beta');
  const title = [fineNotices.FINE_SERVICE_NAME,'翻译至简体中文'];
  new FineIntro(view,{status:'已配置'}).initialRender();
  assert.deepEqual(emitted('Text.create'),[...title,'已配置',...rows]);
  assert.deepEqual(emitted('Text.textAlign'),Array(4).fill('left'));
  for (const options of [{}, {files:true}, {reuse:true,hint:'复用'}]) {
    log.length = 0;
    const taps = [];
    FineConfirmPanel.call(view,{options:{accept:'确认提交',...options},choose: value => taps.push(value)});
    assert.equal(emitted('Image.create').length,1);
    assert.equal(emitted('SymbolGlyph.create').length,options.reuse ? 0 : 4);
    assert.deepEqual(emitted('Text.create'),[...title,...(options.reuse ? [options.hint] : rows),
      ...(options.files ? [fineNotices.FINE_PUBLIC_NOTICE] : [])]);
    assert.deepEqual(emitted('Button.createWithLabel'),['取消',options.files ? '同意使用公开链接' : '确认提交']);
    const ops = log.map(item => item[0]);
    assert.ok(ops.indexOf('Scroll.pop') > ops.indexOf('Scroll.create'));
    assert.ok(ops.indexOf('Button.createWithLabel') > ops.indexOf('Scroll.pop'));
    for (const tap of emitted('Button.onClick')) tap();
    assert.deepEqual(taps,[false,true]);
  }
  console.log('PASS • shared Grok header, four left-aligned notices and fixed confirmation actions');

  // Repaint the existing action grid without rebuilding it when the job changes.
  const detail = vm.runInNewContext(stripTypeScriptTypes('new class {\n' + [
    'NativeDetailActions', 'NativeDetailSquareButton', 'fineActionLabel', 'fineActionSubtitle',
    'requestFineTranslation'
  ].map(name => compiledBuilder(name) + '\n}').join('\n') + '\n}'), {
    ...widgets, ButtonType:{}, ButtonStyleMode:{}, FontWeight:{}, ImageFit:{}, FlexAlign:{}, HorizontalAlign:{}
  });
  const observers = [], clicks = [];
  Object.assign(detail, view, {
    nativeDetail: {cover:''}, NativeDetailReadButton() {}, NativeFavoriteBar() {},
    galleryBookmarkLabel: () => '已书签', queuedStateText: () => '加入队列',
    fineBusy: () => detail.busy, fineAvailable: () => detail.ready, fineUpdateAvailable: () => detail.update,
    startFine: update => clicks.push(['start',update]), openFineQueue: tasks => clicks.push(['tasks',tasks]),
    observeComponentCreation2(fn, component) {
      if (component === widgets.Text || component === widgets.Button) observers.push(fn);
      fn(1, true);
    }
  });
  log.length = 0;
  detail.NativeDetailActions();
  assert.equal(emitted('Image.create').length, 1);
  assert.equal(emitted('SymbolGlyph.create').length, 2);
  for (const [ready, busy, update, title, subtitle] of [
    [false,false,false,'精翻','简体中文'], [false,true,false,'精翻中','查看任务'],
    [true,false,false,'重新精翻','已完成'], [true,false,true,'重新精翻','有更新']
  ]) {
    Object.assign(detail, {ready, busy, update});
    log.length = 0;
    for (const fn of observers) fn(1, false);
    assert.deepEqual(emitted('Text.create').slice(-4), ['下载','加入队列',title,subtitle]);
    assert.equal(emitted('Button.accessibilityText').at(-1), title);
    assert.equal(emitted('Button.accessibilityDescription').at(-1), subtitle);
    emitted('Button.onClick').at(-1)();
  }
  assert.deepEqual(clicks, [['start',false],['tasks',true],['start',false],['start',true]]);
  console.log('PASS • Grok tile repaints in place beside download and keeps the correct action');
}
