import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import vm from 'node:vm';

// Production Index methods, shared preference store and deterministic timers.
// There is no actual filesystem, account, UI or handoff in the VM.
const read = name => readFileSync(new URL('../entry/src/main/ets/' + name + '.ets', import.meta.url), 'utf8');
const index = read('pages/Index');
const layout = read('reader/ReaderLayout').replace(/^export /gm, '');
const keys = read('constants/AppConstants').split('\n').filter(line => line.startsWith('export const READER_'))
  .join('\n').replaceAll('export ', '');
const workspaceKeys = read('navigation/WorkspacePolicy').split('\n')
  .filter(line => line.startsWith('export const ')).join('\n').replaceAll('export ', '');
const backup = read('library/LibraryBackup');
const restore = backup.slice(backup.indexOf('function checkedSetting('), backup.indexOf('export function parseLibraryBackup('));
function method(name) {
  const start = index.search(new RegExp('\\n  (?:private )?(?:async )?' + name + '\\('));
  assert.notEqual(start, -1, 'missing ' + name);
  return index.slice(start, index.indexOf('\n  }', start) + 4);
}
const methods = ['togglePrivateBrowsing', 'readerBookId', 'readReaderLayout', 'flushReaderLayout', 'setReaderLayout',
  'changeLayout', 'changeReaderMode', 'loadReaderBookOptions', 'loadReaderSettings', 'isReaderContainScaling',
  'normalizeReaderSettingValue', 'recordHistory', 'persistCurrentReaderProgress', 'stopReaderRuntimeState',
  'refreshHandoff', 'setReaderDirection', 'refreshSessionSettings', 'onPageShow', 'onPageHide', 'readerModeSelected',
  'selectReaderMode', 'ReaderLibraryPreferences', 'ReaderSpreadOptions', 'setReaderBookMemory', 'ReaderModeSetting'].map(method);
const script = stripTypeScriptTypes([layout, keys, workspaceKeys, restore, 'class Reader {', ...methods, '}',
  '({ Reader, validReaderLayout, readerPreset, validatedLayout })'].join('\n'));

function fixture() {
  const values = new Map();
  const events = [];
  const pending = new Map();
  let serial = 0;
  const { Reader, validReaderLayout, readerPreset, validatedLayout } = vm.runInNewContext(script, {
    clampNumber: (n, low, high) => Math.max(low, Math.min(n, high)),
    setTimeout(fn) { pending.set(++serial, fn); return serial; },
    clearTimeout(id) { pending.delete(id); },
    workspaceBridge: { setPosition(_ctx, _owner, p) { if (p) events.push('handoff'); } },
    sharedGalleryUrl: v => v, LOCAL_LIST_LOAD_LIMIT:100
  });
  const get = (key, fallback) => values.get(key) ?? fallback;
  function make() {
    const r = Object.assign(new Reader(), {
      settingsStore:values, readBoolean:get, readString:get, readNumber:get,
      writeValue(key, value) { values.set(key, value); return true; },
      privateBrowsing:get('private_browsing', false), readerLoadSerial:0,
      workspaceReady:true, updatePopupPageVisible:true, getUIContext:()=>({getHostContext:()=>({})}),
      handoffEnabled:true, shouldShowAppLockOverlay:()=>false, readerInput:{enable(){}},
      readerPageDataSource:{reload(){}}, nativeViewMode:'list', siteMode:'e',
      nativeReaderPage:{pageIndex:5}, readerProgressByGallery:new Map(),
      currentGalleryProgressKey() { return this.readerBookId(); },
      readerTotalPageCount:()=>12, saveReaderProgressSettings() { events.push('progress'); },
      historyItems:[], historyKey:item=>String(item.gid), nowLabel:()=>'', toHistoryItem:item=>item,
      saveHistoryItems() { events.push('history'); },
      animateReaderControls:fn=>fn(), applyReaderWindowState(){}, toast(){}, rebuildReaderPageDataSource(){},
      queueMangaTranslation(){},
      hideReaderTopInfo(){}, cancelReaderPrefetchWindow(){}, stopReaderClockTicker(){}, stopReaderAutoTransfer(){},
      refreshReaderInput(){}, refreshPrivacySettingsFromStore(){}, loadLibrarySettings(){}, loadDownloadLibrarySettings(){},
      loadReaderProgressSettings(){}, refreshPersistedCookieState(){}, refreshSearchFilterSettings(){},
      syncDownloadStateFromDatabase(){}, updateDownloadStatePolling(){}, requireAppUnlockIfNeeded(){},
      applyPendingDownloadRouteEvent(){}, consumeWorkspaceAction(){}, switches:new Map(),
      SettingsSwitchItem(label, _description, _getter, action) { this.switches.set(label, action); },
      ReaderSwitchSetting(label, _getter, _enabled, action) { this.switches.set(label, action); },
      ReaderSelectSetting(label, _options, _selected, action) { this.switches.set(label, action); },
      toggle(label, value) {
        this.switches.clear();
        this.ReaderLibraryPreferences();
        this.ReaderModeSetting('阅读模式');
        this.ReaderSpreadOptions();
        this.switches.get(label)(value);
      },
      start(site, gid) {
        this.siteMode = site;
        this.nativeDetail = { gid, site, pages:12, detailUrl:'gallery' };
        this.nativeViewMode = 'reader';
        this.loadReaderBookOptions();
      },
      exit() {
        this.stopReaderRuntimeState();
        this.nativeViewMode = 'list';
      }
    });
    r.loadReaderSettings();
    return r;
  }
  return { make, values, events, validReaderLayout, readerPreset, validatedLayout, pending };
}

test('all combinations of single, dual and strip round-trip with independent cover and offset', () => {
  const { make, values, validReaderLayout } = fixture();
  values.set('reader_layout_by_book', true);
  const r = make();
  for (const from of [0,1,2]) for (const to of [0,1,2]) {
    for (const cover of [false,true]) for (const offset of [false,true]) {
      r.start('e', 12);
      r.changeReaderMode(from);
      r.changeLayout(v => { v.cover = cover; v.offset = offset; v.crop = true; });
      r.changeReaderMode(to);
      assert.equal(validReaderLayout(r.readerLayout), true);
      r.exit();
      r.start('e', 12);
      const v = r.readerLayout;
      assert.deepEqual([v.dual,v.continuous,v.cover,v.offset,v.crop], [to === 1,to === 2,cover,offset,true]);
      r.exit();
      assert.equal(r.readerLayout.crop, false);
    }
  }
});

test('a fast exit flushes per-book changes without spilling to another site with the same gid', () => {
  const { make, values, readerPreset, pending } = fixture();
  values.set('reader_default_layout', JSON.stringify(readerPreset(2)));
  values.set('reader_layout_by_book', true);
  const r = make();
  r.start('e', 17);
  r.changeReaderMode(1);
  r.changeLayout(v => { v.cover = true; });
  r.exit();
  assert.equal(pending.size, 0);
  r.start('ex', 17);
  assert.equal(r.readerLayout.direction, '0');
  assert.equal(r.readerLayout.dual, false);
  r.changeReaderMode(2);
  r.exit();
  const reopened = make();
  reopened.start('e', 17);
  assert.ok(reopened.readerLayout.dual && reopened.readerLayout.cover);
  reopened.exit();
  reopened.start('ex', 17);
  assert.ok(reopened.readerLayout.continuous);
  reopened.exit();
  values.set('reader_layout_by_book', false);
  const global = make();
  global.start('e', 17);
  assert.equal(global.readerLayout.direction, '0');
  assert.equal(global.readerLayout.dual, false);
  assert.equal(JSON.parse(values.get('reader_layout_e-17')).cover, true);
});

test('private reading suppresses history, progress and handoff through mode changes and exit', () => {
  const { make, events } = fixture();
  const r = make();
  r.togglePrivateBrowsing();
  r.start('e', 88);
  r.recordHistory(r.nativeDetail);
  for (const mode of [1,2,0]) {
    r.changeReaderMode(mode);
    r.refreshHandoff();
    r.persistCurrentReaderProgress();
  }
  r.exit();
  assert.deepEqual(events, []);
  r.togglePrivateBrowsing();
  r.start('e', 88);
  r.recordHistory(r.nativeDetail);
  r.refreshHandoff();
  r.persistCurrentReaderProgress();
  assert.deepEqual(events, ['history','handoff','progress']);
});

test('a second Index turning on private and per-book reading takes effect on the returning page immediately', () => {
  const { make, values, events } = fixture();
  values.set('reader_continuation_enabled', true);
  const home = make();
  home.onPageHide();
  const settings = make();
  settings.togglePrivateBrowsing();
  settings.setReaderBookMemory(true);
  settings.toggle('音量键翻页', false);
  settings.toggle('读完自动打开下一本离线书', true);
  settings.onPageHide();
  home.onPageShow();
  assert.equal(home.privateBrowsing, true);
  assert.equal(home.readerRememberBook, true);
  assert.equal(home.readerAutoNextBook, true);
  home.start('e', 12);
  home.recordHistory(home.nativeDetail);
  home.selectReaderMode(1);
  home.refreshHandoff();
  home.persistCurrentReaderProgress();
  home.exit();
  assert.deepEqual(events, []);
  assert.equal(values.has('reader_default_layout'), false);
  assert.equal(JSON.parse(values.get('reader_layout_e-12')).dual, true);
  settings.togglePrivateBrowsing();
  settings.setReaderBookMemory(false);
  home.onPageShow();
  home.start('e', 12);
  assert.equal(home.readerLayout.dual, false);
  home.recordHistory(home.nativeDetail);
  home.refreshHandoff();
  home.persistCurrentReaderProgress();
  assert.deepEqual(events, ['history','handoff','progress']);
});

test('foregrounding a reader keeps the current book layout and honors a new privacy setting before handoff', () => {
  const { make, values, events } = fixture();
  values.set('reader_layout_by_book', true);
  values.set('reader_continuation_enabled', true);
  const r = make();
  r.start('e', 19);
  r.selectReaderMode(1);
  r.toggle('封面独立显示', true);
  r.onPageHide();
  make().togglePrivateBrowsing();
  r.onPageShow();
  assert.equal(r.readerLayout.dual, true);
  assert.equal(r.readerLayout.cover, true);
  assert.deepEqual(events, []);
});

test('reselecting an active preset does nothing and changing mode keeps common display and gesture preferences', () => {
  const { make, pending } = fixture();
  const r = make();
  r.start('e', 12);
  const prefs = { crop:true, cover:true, offset:true, superResolution:true, hdr:true, brightness:29, contrast:42,
    exposure:80, sharpness:32, tapMode:2, tapSize:36, doubleTap:2, rotation:'1', start:'4' };
  r.changeLayout(v => Object.assign(v, prefs));
  for (const target of [1,3,2,0,3,1]) {
    r.selectReaderMode(target);
    assert.equal(r.readerModeSelected(target), true);
    for (const [k,v] of Object.entries(prefs)) assert.equal(r.readerLayout[k], v, k);
    r.flushReaderLayout();
    const before = r.readerLayout;
    r.selectReaderMode(target);
    assert.equal(r.readerLayout, before);
    assert.equal(pending.size, 0);
  }
});

test('strip and paged view keep independent zoom across restart, migration and direction changes', () => {
  const { make, validatedLayout, values } = fixture();
  const r = make();
  r.start('ex', 21);
  r.selectReaderMode(2);
  r.changeLayout(v => { v.scaling = '4'; v.fixedScale = 185; });
  r.toggle('阅读模式', 2);
  r.changeLayout(v => { v.scaling = '4'; v.fixedScale = 220; });
  r.exit();
  const restored = validatedLayout(JSON.parse(values.get('reader_default_layout')));
  values.set('reader_default_layout', JSON.stringify(restored));
  const next = make();
  next.start('ex', 21);
  next.toggle('阅读模式', 0);
  const state = () => [next.readerDirection,next.readerPageScaling,next.readerLayout.fixedScale];
  assert.deepEqual(state(), ['0','4',185]);
  assert.ok(next.readerModeSelected(2));
  next.selectReaderMode(3);
  assert.deepEqual(state(), ['2','4',220]);
  next.setReaderDirection('1');
  assert.deepEqual(state(), ['1','4',185]);
  assert.ok(next.readerModeSelected(0));
  next.selectReaderMode(3);
  next.toggle('阅读模式', 1);
  assert.deepEqual(state(), ['1','4',185]);
  assert.ok(next.readerModeSelected(1));
});

test('legacy strip layouts without a stored paging configuration exit to a highlighted single-page mode', () => {
  const { make, readerPreset, values } = fixture();
  const strip = readerPreset(3);
  for (const key of ['pagedDirection','pagedScaling','pagedFixedScale','stripScale']) delete strip[key];
  values.set('reader_default_layout', JSON.stringify(strip));
  const r = make();
  r.start('e', 22);
  r.toggle('阅读模式', 0);
  assert.ok(r.readerModeSelected(0));
  assert.equal(r.readerDirection, '1');
  assert.equal(r.readerPageScaling, '3');
});
