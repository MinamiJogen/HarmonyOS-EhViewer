import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';
import { fineNotices } from './fine-notice-fixture.mjs';

const read = name => readFileSync(new URL('../entry/src/main/ets/reader/translation/' + name + '.ets', import.meta.url), 'utf8');
const keyModule = read('FineKey').replace(/^import .+;$/gm, '').replace(/^export /gm, '');
const manager = read('MangaModelManager');
const card = manager.slice(manager.indexOf('struct FineServiceCard'));
const handlers = card.slice(card.indexOf('  aboutToAppear('), card.indexOf('  @Builder'));
const script = new vm.Script(stripTypeScriptTypes(keyModule +
  '\n;({ readFineKey, readFineService, fineModelLabel, saveFineModel, saveFineKey, removeFineKey, Card: class { ' + handlers + ' } })'));

const tick = () => new Promise(resolve => setImmediate(resolve));

test('Grok and local translation have matching section and action geometry without fixed card heights', () => {
  const method = name => {
    const start = manager.indexOf('  private ' + name + '(');
    assert.notEqual(start, -1, name);
    return manager.slice(start, manager.indexOf('\n  }', start));
  };
  assert.doesNotMatch(manager, /ListItemGroup\(\{[^}]*header:/);
  assert.match(manager, /ListItem\(\{ style: ListItemStyle\.CARD \}\) \{\s*this\.ModelHeader\(\);/);
  assert.match(method('ModelHeader'), /Column\(\{ space: 6 \}\)[\s\S]*\.fontSize\(18\)\s*\.fontWeight\(FontWeight\.Bold\)/);
  assert.match(method('ModelHeader'), /\.width\('100%'\)\s*\.padding\(\{ left: 16, right: 16, top: 16, bottom: 12 \}\)/);
  assert.match(method('ServiceControls'), /Column\(\{ space: 8 \}\) \{\s*FineIntro\(\{[^}]*status:[^}]*\}\);\s*Divider\(\)/);
  for (const body of ['ModelCard', 'ServiceControls']) {
    assert.match(method(body), /Column\(\{ space: 8 \}\)[\s\S]*\.width\('100%'\)\s*\.alignItems\(HorizontalAlign\.Start\)\s*\.padding\(16\);$/);
  }
  for (const button of ['Action', 'KeyButton']) {
    assert.match(method(button), /\.layoutWeight\(1\)\s*\.height\(38\)\s*\.padding\(\{ left: 8, right: 8 \}\)\s*\.fontSize\(14\)/);
  }
});

test('Grok model picker uses themed text with a pink selection on both light and dark backgrounds', () => {
  const picker=card.slice(card.indexOf('Select(this.choices'),card.indexOf('.onSelect((index'));
  assert.match(picker,/\.systemMaterial\(IMMERSIVE_INLINE_MATERIAL\)/);
  assert.match(picker,/\.shadow\(\{ radius: 0 \}\)/);
  assert.match(picker,/\.fontColor\(\$r\('sys.color.font_primary'\)\)/);
  assert.match(picker,/\.optionFontColor\(\$r\('sys.color.font_primary'\)\)/);
  assert.match(picker,/\.selectedOptionFontColor\(\$r\('app.color.fine_model_selected'\)\)/);
  assert.match(picker,/\.selectedOptionBgColor\('rgba\(200,107,140,0.18\)'\)/);
  for(const theme of ['base','dark']) {
    const resources=JSON.parse(readFileSync(new URL('../entry/src/main/resources/'+theme+'/element/color.json',import.meta.url),'utf8'));
    const color=resources.color.find(c=>c.name==='fine_model_selected').value;
    const [r,g,b]=color.slice(1).match(/../g).map(hex=>parseInt(hex,16));
    assert.ok(r>b && b>g);
    assert.equal(g>140,theme==='dark');
  }
});
const fast = { id:'grok-4.3', price:.625, context:1000000 };
const latest = { id:'grok-4.7', price:6, context:500000 };

function fixture() {
  const Tag = { SECRET: 1, ALIAS: 2, ACCESSIBILITY: 3, SYNC_TYPE: 16, RETURN_TYPE: 64, CONFLICT_RESOLUTION: 68, DATA_LABEL_NORMAL_1:48 };
  const state = { buffers: [], queries: [], storage: [], dialogs: [], writes: 0, removals: 0, checked:[], updates:0 };
  const records = new Map();
  const keyOf = m => {
    const name = new TextDecoder().decode(m.get(Tag.ALIAS));
    assert.equal(name, 'eharmony.grok-batch.fine.key.v1');
    return name;
  };
  const error = code => Object.assign(new Error('do not display: platform detail'), { code });
  const asset = {
    Tag, Accessibility: { DEVICE_UNLOCKED: 2 }, SyncType: { NEVER: 0 }, ConflictResolution: { OVERWRITE: 0 },
    ReturnType: { ALL: 0 }, ErrorCode: { NOT_FOUND: 24000002, STATUS_MISMATCH: 24000005 },
    async query(query) {
      const mode = query.get(Tag.RETURN_TYPE);
      state.queries.push(mode);
      if (state.waitRead) await state.waitRead;
      if (state.failure) throw error(state.failure);
      if (!records.has(keyOf(query))) throw error(24000002);
      assert.equal(mode, this.ReturnType.ALL);
      if (state.corrupt) return [new Map()];
      const bytes = records.get(keyOf(query)).slice();
      state.buffers.push(bytes);
      return [new Map([[Tag.SECRET, bytes], [Tag.DATA_LABEL_NORMAL_1,state.model]])];
    },
    async add(row) {
      state.writes++;
      const bytes = row.get(Tag.SECRET);
      state.buffers.push(bytes);
      state.policy = [row.get(Tag.ACCESSIBILITY), row.get(Tag.SYNC_TYPE), row.get(Tag.CONFLICT_RESOLUTION)];
      if (state.hold) await state.hold;
      if (state.failure) throw error(state.failure);
      records.set(keyOf(row), bytes.slice());
      state.model = row.get(Tag.DATA_LABEL_NORMAL_1)?.slice();
    },
    async update(query, fields) {
      if (state.hold) await state.hold;
      if (state.failure) throw error(state.failure);
      if (!records.has(keyOf(query))) throw error(24000002);
      assert.deepEqual([...fields.keys()], [Tag.DATA_LABEL_NORMAL_1]);
      state.model = fields.get(Tag.DATA_LABEL_NORMAL_1).slice();
      state.updates++;
    },
    async remove(query) {
      state.removals++;
      if (state.failure) throw error(state.failure);
      if (!records.delete(keyOf(query))) throw error(24000002);
      state.model = undefined;
    }
  };
  let id = 0;
  const timers = new Map();
  const bindings = {
    ...fineNotices,
    asset, Uint8Array,
    setTimeout: (fn, ms) => { timers.set(++id,{fn,ms}); return id; },
    clearTimeout: n => timers.delete(n),
    fineModels: async key => { state.checked.push(key); return state.models ? state.models(key) : [fast,latest]; },
    validFineModel: id => [fast.id,latest.id].includes(id),
    AppStorage: { setOrCreate: (k, v) => state.storage.push([k, v]) },
    IMMERSIVE_DIALOG_MATERIAL: {},
    util: {
      TextEncoder: class { encodeInto(s) { return new TextEncoder().encode(s); } },
      TextDecoder: { create: () => ({ decodeToString: a => new TextDecoder().decode(a) }) }
    }
  };
  const restart = () => script.runInNewContext({ ...bindings });
  const api = restart();
  const panel = Object.assign(new api.Card(), {
    visible: true, editing: false, configured: false, pending: false, unavailable: false, draft: '', message: '',
    choice:-1, choices:[], ticket:0, checking:false, lookupTimer:-1, backgrounded:false,
    getUIContext: () => ({ showAlertDialog: x => state.dialogs.push(x) })
  });
  const run = async () => {
    const items = [...timers.values()];
    timers.clear();
    for (const item of items) item.fn();
    await tick();
  };
  return { ...api, state, panel, restart, timers, run };
}

test('unlocked device reads key and model from the same record and replacement never deletes first', async () => {
  const { state, readFineKey, readFineService, saveFineKey, removeFineKey, restart } = fixture();
  assert.deepEqual(structuredClone(await readFineService()), { key: '', model: '' });
  await saveFineKey('  xai-fake-key-1\n', fast.id);
  assert.deepEqual(state.policy, [2, 0, 0]);
  assert.deepEqual(structuredClone(await restart().readFineService()), { key: 'xai-fake-key-1', model: fast.id });
  assert.deepEqual(state.queries, [0, 0]);
  await saveFineKey('xai-fake-key-2');
  assert.equal(state.removals, 0);
  assert.equal(await readFineKey(), 'xai-fake-key-2');
  await removeFineKey();
  await removeFineKey();
  assert.deepEqual(structuredClone(await readFineService()), { key: '', model: '' });
  assert.equal(await readFineKey(), '');
  assert.ok(state.buffers.every(buffer => buffer.every(byte => byte === 0)));
});

test('invalid replacement, locked device and asset errors stay distinct from an absent key and never leak details', async () => {
  const { state, saveFineKey, readFineKey, removeFineKey } = fixture();
  await saveFineKey('xai-original');
  for (const invalid of ['', '  ', 'key\r\nHeader: text', 'Bearer test', 'a'.repeat(1025), '中文']) {
    await assert.rejects(saveFineKey(invalid), /请输入/);
  }
  assert.equal(state.writes, 1);
  state.failure = 24000005;
  await assert.rejects(readFineKey(), /解锁/);
  state.failure = 24000001;
  await assert.rejects(saveFineKey('xai-fake-key-3'), /^Error: 无法将 API Key 保存到系统凭据库，请解锁设备后重试$/);
  await assert.rejects(readFineKey(), /^Error: 无法从系统凭据库读取 API Key，请稍后再试$/);
  await assert.rejects(removeFineKey(), /无法从系统凭据库移除/);
  state.failure = undefined;
  state.corrupt = true;
  await assert.rejects(readFineKey(), /更换/);
  state.corrupt = false;
  assert.equal(await readFineKey(), 'xai-original');
  assert.ok(state.buffers.every(buffer => buffer.every(byte => byte === 0)));
});

test('service card keeps passwords masked and clears pending drafts on cancel, background and dismissal', async () => {
  assert.match(manager, /Text\(this\.licenseTitle\)/);
  assert.match(card, /type\(InputType\.Password\)\.showPasswordIcon\(false\)/);
  assert.match(card, /enableAutoFill\(false\).*enablePreviewText\(false\).*CopyOptions\.None/);
  assert.doesNotMatch(card, /readFineKey\(|@State private draft/);
  const { state, panel } = fixture();
  await panel.refreshKey();
  for (const close of ['closeEditor', 'backgroundChanged', 'aboutToDisappear']) {
    Object.assign(panel, { editing: true, draft: 'xai-fake-key', backgrounded: close === 'backgroundChanged' });
    panel[close]();
    assert.equal(panel.draft, '');
    await panel.changeKey(false);
  }
  assert.equal(state.writes, 0);
  assert.deepEqual(state.storage, []);
});

test('manager prevents duplicate submits and confirms removal without exposing credentials in app state', async () => {
  const { panel, state, readFineKey, run } = fixture();
  let release;
  state.hold = new Promise(resolve => { release = resolve; });
  panel.beginEditor();
  panel.changeDraft('xai-only-in-asset-store');
  await run();
  const job = panel.changeKey(false);
  await panel.changeKey(false);
  assert.equal(state.writes, 1);
  release();
  await job;
  assert.equal(panel.draft, '');
  assert.equal(panel.editing, false);
  await panel.refreshKey();
  assert.equal(panel.configured, true);
  panel.confirmKeyRemoval();
  const [cancel, remove] = state.dialogs[0].buttons;
  cancel.action();
  assert.equal(await readFineKey(), 'xai-only-in-asset-store');
  remove.action();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(await readFineKey(), '');
  assert.deepEqual(state.storage, [['ehGrokBatchKeyConfigured', true], ['ehGrokBatchKeyConfigured', false]]);
  assert.ok(!JSON.stringify(state.dialogs).includes('xai-only-in-asset-store'));
});

test('Batch accepts inference keys, rejects other providers and checks only the dedicated credential', async () => {
  const { panel, saveFineKey, readFineKey, state } = fixture();
  for (const invalid of ['sk-credential', 'Sk-other', ' key-other ']) {
    await assert.rejects(saveFineKey(invalid), /Grok API Key/);
  }
  assert.equal(state.writes, 0);
  await saveFineKey('xai-inference');
  await panel.refreshKey();
  assert.equal(panel.configured, true);
  assert.deepEqual(state.queries, [0]);
  assert.deepEqual(state.checked,['xai-inference']);
  assert.equal(await readFineKey(), 'xai-inference');
  assert.doesNotMatch(keyModule + card, /legacy|OpenAI|grok-build|Grok Build|Cloud Agents|ZIP/i);
  assert.match(card, /@StorageLink\('ehGrokBatchKeyConfigured'\)/);
  assert.equal(fineNotices.FINE_SERVICE_NAME, 'Grok 画廊精翻 Beta');
  assert.equal(card.match(/\bFineIntro\(/g).length, 1);
  assert.doesNotMatch(card, /FINE_BETA_NOTICE|ServiceHeader|Grok Files/);
  assert.doesNotMatch(card, /预读|首次精翻时验证/);
  assert.match(card, /Select\(this\.choices\.map.*fineModelLabel/);
  assert.doesNotMatch(card, /fineOutputPrice|Batch 实际扣费/);
  assert.match(card, /添加 API Key/);
});

test('creating a new key opens the official console without sending any saved or draft key', async () => {
  const { panel, state } = fixture();
  const links = [];
  panel.draft = 'not-for-the-browser';
  const context = { startAbility: async want => { links.push(want); } };
  panel.getUIContext = () => ({ getHostContext: () => context });
  await panel.openGrokKeys();
  assert.equal(links.length, 1);
  assert.equal(links[0].uri, 'https://console.x.ai/team/default/api-keys');
  assert.equal(links[0].action, 'ohos.want.action.viewData');
  assert.deepEqual(Object.keys(links[0]).sort(), ['action', 'entities', 'uri']);
  assert.deepEqual(state.queries, []);
  context.startAbility = async () => { throw new Error('private'); };
  await panel.openGrokKeys();
  assert.match(panel.message, /无法打开浏览器/);
  assert.doesNotMatch(panel.message, /private/);
});

test('an edit probes a settled key once, then persists the selected model atomically with the masked credential', async () => {
  const { panel, state, run, timers, restart, fineModelLabel } = fixture();
  panel.beginEditor();
  panel.changeDraft('xai-');
  panel.changeDraft('xai-new');
  panel.changeDraft('  xai-new-key   ');
  assert.equal(timers.size,1);
  assert.ok([...timers.values()][0].ms <= 500);
  assert.equal(panel.checking,true);
  await panel.changeKey(false);
  assert.equal(state.writes,0);
  await run();
  assert.deepEqual(state.checked,['xai-new-key']);
  assert.equal(panel.checking,false);
  assert.equal(panel.choice,1);
  assert.equal(fineModelLabel(latest),'grok-4.7 · $6.00/1M');
  assert.equal(fineModelLabel(fast),'grok-4.3 · $0.625/1M');
  assert.equal(fineModelLabel({...fast,price:-1}),'grok-4.3 · 价格未返回');
  await panel.selectModel(0);
  assert.equal(state.updates,0);
  await panel.changeKey(false);
  assert.equal(panel.editing,false);
  assert.deepEqual({...await restart().readFineService()},{key:'xai-new-key',model:'grok-4.3'});
  assert.equal(state.writes,1);
  assert.equal(JSON.stringify(state.storage).includes('xai-new-key'),false);
  assert.equal(panel.draft,'');
  await panel.refreshKey();
  assert.equal(panel.choice,0);
  await panel.selectModel(1);
  assert.equal(state.writes,1);
  assert.equal(state.updates,1);
  assert.deepEqual({...await restart().readFineService()},{key:'xai-new-key',model:'grok-4.7'});
  state.failure = 24000005;
  await panel.selectModel(0);
  assert.equal(panel.choice,1);
  assert.match(panel.message,/无法保存精翻模型/);
  state.failure = undefined;
  assert.equal((await restart().readFineService()).model,'grok-4.7');
});

test('stale lookups are ignored after edits, backgrounding, removal or leaving the settings sheet', async () => {
  for (const event of ['edit','background','close','remove']) {
    const {panel, state, run, saveFineKey} = fixture();
    let complete;
    state.models = key => key === 'xai-old' ? new Promise(resolve => {complete = resolve;}) : [fast];
    if (event === 'remove') {
      await saveFineKey('xai-old');
      void panel.refreshKey();
      await tick();
    } else {
      panel.beginEditor();
      panel.changeDraft('xai-old');
      await run();
    }
    assert.equal(panel.checking,true);
    if (event === 'edit') {
      panel.changeDraft('xai-new');
      await run();
      assert.equal(panel.choice,0);
    } else if (event === 'close') panel.aboutToDisappear();
    else if (event === 'remove') await panel.changeKey(true);
    else { panel.backgrounded = true; panel.backgroundChanged(); }
    complete([latest]);
    await tick();
    assert.equal(panel.checking,false);
    assert.deepEqual(Array.from(panel.choices,row=>row.id),event === 'edit' ? ['grok-4.3'] : []);
    assert.equal(panel.draft,event === 'edit' ? 'xai-new' : '');
    assert.equal(panel.message.includes('xai-old'),false);
  }
});

test('no key replacement on permission failures or empty model lists; no stale credential in error messages', async () => {
  const {panel,state,saveFineKey,readFineService,run} = fixture();
  await saveFineKey('xai-in-use');
  await panel.refreshKey();
  state.models = async key => { throw new Error('网络错误 ' + key); };
  panel.beginEditor();
  panel.changeDraft('xai-should-not-print');
  await run();
  assert.match(panel.message,/网络错误/);
  assert.doesNotMatch(panel.message,/xai-should-not-print/);
  await panel.changeKey(false);
  state.models = async () => [];
  panel.changeDraft('xai-empty');
  await run();
  assert.match(panel.message,/暂无/);
  await panel.changeKey(false);
  assert.equal(state.writes,1);
  assert.deepEqual({...await readFineService()},{key:'xai-in-use',model:'grok-4.7'});
  assert.ok(state.buffers.every(buffer => buffer.every(byte => byte === 0)));
});

test('keys saved before the model selector retain their secret without requiring a rewrite', async () => {
  const {panel,state,saveFineKey,readFineService} = fixture();
  await saveFineKey('xai-v1');
  state.model = undefined;
  assert.deepEqual({...await readFineService()},{key:'xai-v1',model:''});
  state.models = async () => [fast];
  await panel.refreshKey();
  assert.equal(panel.choice,0);
  assert.equal(panel.draft,'');
  assert.equal(state.writes,1);
  assert.equal(state.updates,0);
  state.model = new TextEncoder().encode(latest.id);
  await panel.refreshKey();
  assert.equal(panel.choice,-1);
  assert.match(panel.message,/重新选择/);
  await panel.selectModel(0);
  assert.equal((await readFineService()).model,fast.id);
});

test('backgrounding a pending credential query cannot leave settings disabled when returning immediately', async () => {
  const {panel,state,saveFineKey} = fixture();
  await saveFineKey('xai-read');
  let release;
  state.waitRead = new Promise(resolve=>{ release = resolve; });
  const first = panel.refreshKey();
  assert.equal(panel.pending,true);
  panel.backgrounded = true;
  panel.backgroundChanged();
  panel.backgrounded = false;
  panel.backgroundChanged();
  release();
  await first;
  await tick();
  assert.equal(panel.pending,false);
  assert.equal(panel.checking,false);
  assert.equal(panel.choice,1);
  assert.deepEqual(state.checked,['xai-read']);
});

test('returning during key or model writes refreshes the saved selection without restoring the draft', async () => {
  for (const editing of [true, false]) {
    const { panel, state, saveFineKey, run } = fixture();
    if (editing) {
      panel.beginEditor();
      panel.changeDraft('xai-write');
      await run();
      await panel.selectModel(0);
    } else {
      await saveFineKey('xai-write');
      await panel.refreshKey();
    }
    let release;
    state.hold = new Promise(resolve => { release = resolve; });
    const write = editing ? panel.changeKey(false) : panel.selectModel(0);
    assert.equal(panel.pending, true);
    panel.backgrounded = true;
    panel.backgroundChanged();
    panel.backgrounded = false;
    panel.backgroundChanged();
    release();
    await write;
    await tick();
    assert.equal(panel.pending, false);
    assert.equal(panel.draft, '');
    assert.equal(panel.choice, 0);
    assert.deepEqual(state.checked, ['xai-write', 'xai-write']);
  }
});
