import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = file => readFileSync(new URL('../entry/src/main/' + file, import.meta.url), 'utf8');
const page = read('ets/pages/Index.ets');
const rail = read('ets/components/WorkspaceRail.ets');
const policy = read('ets/navigation/WorkspacePolicy.ets');
const bridge = read('ets/navigation/WorkspaceBridge.ets');
const clean = code => stripTypeScriptTypes(code.replace(/^import [\s\S]+?;\n/gm, '').replace(/^export /gm, ''));
const entry = read('ets/entryability/EntryAbility.ets');
const url = 'https://e-hentai.org/g/15/ab0123cdef/';

function api() {
  const store = new Map();
  const context = {
    AppStorage: { get: key => store.get(key), setOrCreate: (key, value) => store.set(key, value) },
    AbilityConstant: { ContinueState: { ACTIVE: 1, INACTIVE: 0 } },
    window: { WindowEventType: { WINDOW_DESTROYED: 'destroy' } },
    systemShare: { getSharedData: want => want.data },
    unifiedDataChannel: { Image: class {}, File: class {} }
  };
  const exposed = '({ workspaceWidths, sharedGalleryUrl, decodePosition, importKind, validShortcut, ' +
    'workspaceBridge, droppedFile, CONTINUATION_KEY, GRIP_WIDTH })';
  return { ...vm.runInNewContext(clean(policy + '\n' + bridge + '\n' + exposed), context), store };
}

test('one physical pixel across a fold or shelf breakpoint changes layouts in either direction', () => {
  const methods = ['viewportLengthToNumber', 'updatePageViewportSize'].map(name => {
    const start = page.indexOf('  private ' + name + '(');
    assert.ok(start >= 0);
    return page.slice(start, page.indexOf('\n  }', start) + 4);
  });
  const { workspaceWidths } = api();
  const { View, downloadCompact, downloadBodyWidth } = vm.runInNewContext(clean([
    read('ets/download/DownloadLayout.ets'), 'class View {', ...methods, '}',
    '({View, downloadCompact, downloadBodyWidth})'
  ].join('\n')));
  const view = Object.assign(new View(), { pageViewportWidth: 1, pageViewportHeight: 1 });
  for (const boundary of [412, 600, 736]) {
    for (const px of [boundary * 3 - 1, boundary * 3, boundary * 3 - 1]) {
      view.updatePageViewportSize({ width: px / 3, height: 744 });
      const width = view.pageViewportWidth;
      const above = px >= boundary * 3;
      if (boundary === 412) {
        assert.equal(downloadCompact(downloadBodyWidth(width)), !above, 'toolbar at ' + px + 'px');
      } else {
        const columns = boundary === 600 ? 2 : 3;
        assert.equal(workspaceWidths(width, .32, .25, false, columns).columns,
          above ? columns : columns - 1, 'folded workspace at ' + px + 'px');
      }
    }
  }
});

test('foldable layout keeps the detail and both grip positions in bounds', () => {
  const { workspaceWidths, GRIP_WIDTH } = api();
  for (const w of [320, 659, 660, 853, 959, 960, 1024, 1400, 2048]) {
    for (const left of [-20, 0.32, 20, NaN]) {
      for (const right of [-10, 0.25, 10, Infinity]) {
        for (const movingPreview of [false, true]) {
          const box = workspaceWidths(w, left, right, movingPreview);
          assert.equal(box.columns, w < 660 ? 1 : w < 960 ? 2 : 3);
          assert.equal(box.detail + box.list + box.previews + GRIP_WIDTH * (box.columns - 1), w);
          assert.ok(box.detail >= Math.min(w, 376));
          assert.ok(w < 660 ? box.list === 0 : box.list >= 216);
          assert.ok(w < 960 ? box.previews === 0 : box.previews >= 220);
        }
      }
    }
  }
  const initial = workspaceWidths(1280, 0.32, 0.25);
  assert.equal(workspaceWidths(1280, 4, 0.25).previews, initial.previews);
  assert.equal(workspaceWidths(1280, 0.32, 4, true).list, initial.list);
});

test('physical fold status selects compact layouts and a narrow freeform window falls back gracefully', () => {
  const { workspaceWidths } = api();
  const size = (width, fold) => workspaceWidths(width, 0.32, 0.25, false, fold);
  assert.equal(size(960, 1).columns, 1);
  assert.equal(size(600, 2).columns, 2);
  assert.equal(size(1024, 2).columns, 2);
  assert.equal(size(744, 3).columns, 3);
  assert.equal(size(720, 3).columns, 2);
  assert.equal(size(440, 3).columns, 1);
  for (let width = 600; width <= 1000; ++width) {
    const box = workspaceWidths(width, 100, 100, true, 3);
    assert.ok(box.detail >= 336);
    assert.ok(box.list >= 164);
    if (box.columns === 3) assert.ok(box.previews >= 180);
  }
  assert.match(entry, /FOLD_STATUS_EXPANDED_WITH_SECOND_EXPANDED/);
  assert.match(entry, /display.off\('foldStatusChange', this.foldChanged\)/);
});

test('links and continuation accept canonical EH gallery locations only', () => {
  const { sharedGalleryUrl, decodePosition } = api();
  assert.equal(sharedGalleryUrl('分享（http://E-HENTAI.ORG/g/15/AB0123cdef/?p=1#top）'), url);
  assert.equal(sharedGalleryUrl('https://exhentai.org/g/15/AB0123cdef'), url.replace('e-h', 'exh'));
  for (const bad of ['https://e-hentai.org.test/g/15/ab0123cdef/', 'local://book/e/15/2',
    url.replace('/15/', '/0/'), url.replace('ab01', 'xyz'), url.replace('ab01', '123abc'),
    url.replace('https:', 'javascript:'), url.replace('https://', 'https://username@')]) {
    assert.equal(sharedGalleryUrl(bad), '');
    assert.equal(decodePosition(JSON.stringify({ url: bad, page: 2 })), undefined);
  }
  for (const page of [-1, 0, 1.5, '1', 100001]) {
    assert.equal(decodePosition(JSON.stringify({ url, page })), undefined);
  }
  const safe = decodePosition(JSON.stringify({ url, page: 17, cookies: 'never transfer' }));
  assert.deepEqual({ ...safe }, { url, page: 17 });
  assert.equal(decodePosition('x'.repeat(500)), undefined);
  assert.equal(decodePosition('{'), undefined);
});

test('a late share cannot override a newer launch and no two pages consume the same event', async () => {
  const { workspaceBridge: bridge, CONTINUATION_KEY } = api();
  let resolve;
  const action = 'ohos.want.action.sendData';
  const data = new Promise(done => { resolve = done; });
  const late = bridge.receive({ action, data }, false);
  await bridge.receive({ parameters: { ehShortcut: 'search' } }, false);
  resolve({ getRecords: () => [{ content: url }] });
  await late;
  assert.equal(bridge.takeAction().kind, 'search');
  assert.equal(bridge.takeAction(), undefined);
  await bridge.receive({ action, data }, false);
  assert.equal(bridge.takeAction().value, url);
  await bridge.receive({ action, data: { getRecords: () => [{ content: 'not a link' }] } }, false);
  assert.equal(bridge.takeAction().kind, 'invalid');
  const params = { [CONTINUATION_KEY]: JSON.stringify({ url, page: 5 }) };
  await bridge.receive({ parameters: params }, false);
  assert.equal(bridge.takeAction(), undefined);
  await bridge.receive({ parameters: params }, true);
  assert.deepEqual({ ...bridge.takeAction() }, { kind: 'resume', value: url, page: 5 });
});

test('only the active reader owns handoff, lock and private/local reading disable it', async () => {
  const { workspaceBridge, sharedGalleryUrl, store } = api();
  const transitions = [];
  const context = { setMissionContinueState: async state => { transitions.push(state); } };
  const method = page.match(/\n  private refreshHandoff\(\): void \{[\s\S]*?\n  \}/)[0];
  const Reader = vm.runInNewContext(clean('(class Reader {' + method + '})'), { workspaceBridge, sharedGalleryUrl });
  const reader = new Reader();
  Object.assign(reader, { getUIContext: () => ({ getHostContext: () => context }), workspaceReady: true,
    updatePopupPageVisible: true, handoffEnabled: true, nativeViewMode: 'reader', nativeDetail: { detailUrl: url },
    nativeReaderPage: { pageIndex: 16 }, workspacePreviewScroller: {}, shouldShowAppLockOverlay: () => false });
  reader.refreshHandoff();
  assert.deepEqual(JSON.parse(workspaceBridge.handoff()), { url, page: 17 });
  workspaceBridge.setPosition(context, {});
  assert.ok(workspaceBridge.handoff());
  store.set('app_lock_foreground_required', true);
  store.set('app_lock_enabled', true);
  assert.equal(workspaceBridge.handoff(), '');
  store.set('app_lock_foreground_required', false);
  for (const prop of ['privateBrowsing', 'offlineReaderActive', 'handoffEnabled', 'updatePopupPageVisible']) {
    reader[prop] = !reader[prop];
    reader.refreshHandoff();
    assert.equal(workspaceBridge.handoff(), '');
    reader[prop] = !reader[prop];
    reader.refreshHandoff();
    assert.ok(workspaceBridge.handoff());
  }
  await workspaceBridge.missionQueue;
  assert.deepEqual(transitions, [1, 0, 1, 0, 1, 0, 1, 0, 1]);
  assert.match(entry, /SUPPORT_CONTINUE_PAGE_STACK_KEY\] = false/);
  assert.match(entry, /SUPPORT_CONTINUE_SOURCE_EXIT_KEY\] = false/);
});

test('subwindow forwards local route, is destroyed once and falls back if unsupported', async () => {
  const { workspaceBridge: bridge } = api();
  const params = { readerPageUrl: 'local://book/e/21/8' };
  const actions = [];
  let destroy;
  let childName;
  const child = {
    on: (_name, callback) => { destroy = callback; },
    setWindowPrivacyMode: async enabled => actions.push(enabled),
    loadContent: async name => actions.push(name),
    showWindow: async () => actions.push('show'),
    destroyWindow: async () => destroy('destroy')
  };
  const closed = () => actions.push('closed');
  assert.equal(await bridge.openChild(params, closed), false);
  bridge.attach({ getMainWindowSync: () => ({ getWindowProperties: () => ({ windowRect: {} }) }),
    createSubWindowWithOptions: async name => { childName = name; return child; } });
  assert.equal(await bridge.openChild(params, closed), true);
  assert.equal(bridge.childRoute(childName), params);
  assert.equal(bridge.childRoute('main'), undefined);
  await bridge.closeChild();
  await bridge.closeChild();
  assert.equal(bridge.childRoute(childName), undefined);
  assert.deepEqual(actions, [true, 'pages/Index', 'show', 'closed']);
  child.showWindow = async () => { throw Error('unsupported'); };
  assert.equal(await bridge.openChild(params, closed), false);
  assert.equal(bridge.getWindow(true), undefined);
});

test('toolbar and system back both close an offline book once and restore the original library site', () => {
  const methods = ['  onBackPress', '  private handleNativeTitleBarBack', '  private returnFromNativeReader']
    .map(name => {
      const start = page.indexOf('\n' + name + '(');
      assert.ok(start >= 0);
      return page.slice(start, page.indexOf('\n  }', start) + 4);
    });
  const Reader = vm.runInNewContext(clean('(class Reader {' + methods.join('\n') + '})'));
  for (const action of ['onBackPress', 'handleNativeTitleBarBack']) {
    const reader = new Reader();
    const operations = [];
    Object.assign(reader, { nativeViewMode: 'reader', offlineReaderActive: true, siteMode: 'e', previousReaderSite: 'ex',
      hasActiveReaderPage: () => true, persistCurrentReaderProgress: () => operations.push('save'),
      stopReaderRuntimeState: () => operations.push('stop'), clearReaderTransitionSnapshot: () => operations.push('clear'),
      clearPushedNativeRouteState: () => operations.push('reset') });
    reader[action]();
    assert.equal(reader.siteMode, 'ex');
    assert.equal(reader.nativeViewMode, 'list');
    assert.equal(reader.offlineReaderActive, false);
    assert.deepEqual(operations, ['save', 'stop', 'clear', 'reset']);
  }
});

test('drag accepts a single local image or archive and rejects mixed or remote data', () => {
  const { importKind, droppedFile } = api();
  const drop = (...rows) => droppedFile({ getData: () => ({ getRecords: () => rows }) });
  const record = { getType: () => 'general.file-uri', getTypes: () => ['general.file-uri'],
    getEntry: () => ({ fileType: 'general.file', oriUri: 'file://docs/path/%E4%BA%A6.CBZ' }) };
  assert.equal(drop(record).kind, 'archive');
  assert.equal(drop(record, record), undefined);
  assert.equal(drop(), undefined);
  assert.equal(importKind('file://media/Photo/887', 'general.image'), 'image');
  assert.equal(importKind('file://docs/data/a.png?token=1', ''), 'image');
  assert.equal(importKind('file://docs/data/b.ZIP', ''), 'archive');
  for (const uri of ['content://foo.jpg', '/tmp/test.jpg', 'https://example.org/1.zip', 'file:///private/a.zip',
    'file://docs/a.zip.pdf', 'file://docs/%xx.jpg']) {
    assert.equal(importKind(uri, ''), '');
  }
});

test('launcher and share declarations resolve to the installed ability and tested routes', () => {
  const { validShortcut } = api();
  const shortcuts = JSON.parse(read('resources/base/profile/shortcuts.json')).shortcuts;
  const resource = JSON.parse(read('resources/base/element/string.json')).string;
  assert.equal(shortcuts.length, 4);
  assert.equal(new Set(shortcuts.map(item => item.shortcutId)).size, 4);
  for (const shortcut of shortcuts) {
    assert.ok(resource.find(row => row.name === shortcut.label.split(':')[1]));
    assert.match(read('resources/base/media/' + shortcut.icon.split(':')[1] + '.svg'), /<svg/);
    assert.ok(validShortcut(shortcut.wants[0].parameters.ehShortcut));
    assert.equal(shortcut.wants[0].abilityName, 'EntryAbility');
  }
  const manifest = JSON.parse(read('module.json5').replace(/,(\s*[}\]])/g, '$1')).module;
  const ability = manifest.abilities.find(row => row.name === 'EntryAbility');
  assert.equal(ability.continuable, true);
  const shares = ability.skills.find(skill => skill.actions.includes('ohos.want.action.sendData'));
  assert.deepEqual(shares.uris.map(uri => uri.utd), ['general.hyperlink', 'general.plain-text']);
});

test('HDS tracks the visible detail panes when folding, resizing or opening a subpage', () => {
  const methods = ['activeNavigationScrollers', 'hasVisibleNativeSubPage', 'currentNativeSubPageScroller',
    'showingSplitDetail', 'splitWidths'].map(name => {
    const start = page.indexOf('  private ' + name + '(');
    assert.notEqual(start, -1, name);
    return page.slice(start, page.indexOf('\n  }', start) + 4);
  });
  const view = vm.runInNewContext(clean([policy, 'new class {', ...methods, '}()'].join('\n')));
  Object.assign(view, {
    nativeViewMode: 'detail', nativeDetail: { gid: 1 }, splitEnabled: true, workspaceItems: () => [{}],
    nativeDetailScroller: 'detail', workspaceRailScroller: 'list', workspacePreviewScroller: 'previews',
    nativeCommentsScroller: 'comments', nativePreviewsScroller: 'all', listRatio: .32, previewRatio: .25
  });
  const scrollers = () => Array.from(view.activeNavigationScrollers());
  for (const [width, fold, panes] of [
    [380, 1, 1], [709, 2, 2], [1061, 3, 3], [709, 2, 2], [380, 1, 1],
    [659, 0, 1], [660, 0, 2], [960, 0, 3], [959, 0, 2]
  ]) {
    Object.assign(view, { pageViewportWidth: width, foldColumns: fold });
    assert.deepEqual(scrollers(), ['detail', 'list', 'previews'].slice(0, panes));
  }
  view.nativeViewMode = 'comments';
  assert.deepEqual(scrollers(), ['comments']);
  view.nativeViewMode = 'previews';
  assert.deepEqual(scrollers(), ['all']);
  view.nativeViewMode = 'detail';
  view.splitEnabled = false;
  assert.deepEqual(scrollers(), ['detail']);
});

test('split panes scroll under the title instead of clipping against fixed outer padding', () => {
  const split = page.slice(page.indexOf('  private SplitDetail('), page.indexOf('  private DropHint('));
  assert.doesNotMatch(split, /\.padding\(\{ top: this\.pageContentStartOffset\(\)/);
  for (const name of ['nativeDetailScroller', 'workspacePreviewScroller']) {
    const start = split.indexOf('Scroll(this.' + name + ') {');
    assert.notEqual(start, -1);
    assert.match(split.slice(start, split.indexOf('ContentTransition({', start)),
      /Column\(\) \{\s*this\.PageContentStartSpacer\(0\)/);
  }
  assert.match(split, /scroller: this\.workspaceRailScroller/);
  assert.match(split, /topInset: this\.pageContentStartOffset\(\)/);
  assert.match(rail, /List\(\{ scroller: this\.scroller/);
  assert.match(rail, /\.contentStartOffset\(this\.topInset\)/);
  assert.match(rail, /\.contentEndOffset\(this\.bottomInset\)/);
  assert.doesNotMatch(rail, /ImmersiveTitleSurface|RailHeader|backgroundBlurStyle|systemMaterial|定位到当前画廊|加载更多/);
  assert.match(rail, /initialIndex: Math.max\(0, this.selectedIndex\(\) - 1\)/);
  assert.match(rail, /\.onScrollIndex\(.*this\.visibleRange\(start, end\)/);
  assert.match(rail, /@Watch\('schedulePrefetch'\) page/);
  assert.match(split, /page: this\.workspacePagination\(\)/);
});

function splitView() {
  const methods = ['currentNavigationTitle', 'workspaceSourceTitle', 'workspacePagination', 'workspaceLoadMore',
    'hasVisibleNativeSubPage', 'showingSplitDetail', 'splitWidths'].map(name => {
    const start = page.indexOf('  private ' + name + '(');
    assert.notEqual(start, -1, name);
    return page.slice(start, page.indexOf('\n  }', start) + 4);
  });
  const view = vm.runInNewContext(clean([policy, rail.slice(0, rail.indexOf('@Component')),
    'new class {', ...methods, '}()'].join('\n')), {
    NAV_HOME: 'home', NAV_SEARCH: 'search', NAV_LIBRARY: 'library', HOME_PAGE_TOP: 'top',
    LIBRARY_FAVORITES: 'favorites', FAVORITE_FILTER_LOCAL: 'local'
  });
  return Object.assign(view, {
    nativeViewMode: 'detail', nativeDetail: { gid: 42 }, splitEnabled: true, workspaceItems: () => [{}],
    activeSection: 'home', pageViewportWidth: 960, foldColumns: 0, listRatio: .32, previewRatio: .25,
    searchResultsActive: true, libraryPanel: 'favorites', topListGallerySupported: true,
    canUseNativeSite: () => true, currentHomeSectionTitle: () => '首页', currentLibraryTitle: () => '收藏夹',
    nativeCommentsTitle: () => '评论', hasActiveReaderPage: () => true
  });
}

test('the native back title follows the split source across fold changes and leaves phone detail untitled', () => {
  const view = splitView();
  for (const [pageViewportWidth, foldColumns] of [[604, 2], [746, 3], [1220, 0]]) {
    Object.assign(view, { pageViewportWidth, foldColumns });
    for (const [section, title] of [['home', '首页'], ['search', '搜索结果'], ['library', '收藏夹']]) {
      view.activeSection = section;
      assert.equal(view.currentNavigationTitle(), title);
    }
  }
  view.foldColumns = 1;
  assert.equal(view.currentNavigationTitle(), '');
  view.foldColumns = 3;
  view.nativeViewMode = 'comments';
  assert.equal(view.currentNavigationTitle(), '评论');
  view.nativeViewMode = 'previews';
  assert.equal(view.currentNavigationTitle(), '');
});

test('the rail prefetches within one viewport, coalesces events, and never loops on errors', () => {
  let tick;
  const loads = [];
  const view = vm.runInNewContext(clean(['new class {',
    rail.slice(rail.indexOf('  private lastVisible:'), rail.indexOf('  private selectedIndex(')), '}()'].join('\n')), {
    setTimeout: action => { assert.equal(tick, undefined); tick = action; return 1; },
    clearTimeout: () => { tick = undefined; }
  });
  const flush = () => { const callback = tick; tick = undefined; callback?.(); };
  Object.assign(view, { items: Array(19), page: { next: 'a' }, onLoadMore: url => loads.push(url) });
  view.visibleRange(0, 5);
  flush();
  assert.deepEqual(loads, []);
  view.visibleRange(6, 11);
  view.visibleRange(7, 12);
  flush();
  assert.deepEqual(loads, ['a']);
  view.visibleRange(10, 15);
  flush();
  assert.deepEqual(loads, ['a']);
  view.page = { next: 'b', loading: true };
  view.schedulePrefetch();
  flush();
  view.page = { next: 'b', failed: true };
  view.schedulePrefetch();
  flush();
  assert.deepEqual(loads, ['a']);
  view.page = { next: 'c' };
  view.items = Array(39);
  view.schedulePrefetch();
  flush();
  assert.deepEqual(loads, ['a']);
  view.visibleRange(31, 34);
  flush();
  assert.deepEqual(loads, ['a', 'c']);
  view.page = { next: 'a' };
  view.schedulePrefetch();
  flush();
  assert.deepEqual(loads, ['a', 'c'], 'a cyclic next URL stops prefetch');
  view.page = { next: 'd' };
  view.schedulePrefetch();
  view.aboutToDisappear();
  flush();
  assert.deepEqual(loads, ['a', 'c']);
});

test('auto-loading keeps detail open and ignores stale cursors, hidden rails and local libraries', () => {
  for (const [activeSection, homePage, list, method] of [
    ['home','front','home','Home'], ['home','top','topListGallery','TopList'],
    ['search','','search','Search'], ['library','','favorite','Favorite']
  ]) {
    const view = Object.assign(splitView(), { activeSection, homePage });
    const calls = [];
    view['loadMore' + method + 'GalleryList'] = keep => calls.push(keep);
    view[list + 'NextUrl'] = 'cursor';
    view.workspaceLoadMore('stale');
    view[list + 'Loading'] = true;
    view.workspaceLoadMore('cursor');
    view[list + 'Loading'] = false;
    view.nativeViewMode = 'reader';
    view.workspaceLoadMore('cursor');
    view.nativeViewMode = 'detail';
    view.splitEnabled = false;
    view.workspaceLoadMore('cursor');
    view.splitEnabled = true;
    view[list + 'ListUrl'] = 'cursor';
    view.workspaceLoadMore('cursor');
    assert.deepEqual(calls, []);
    view[list + 'ListUrl'] = 'first';
    view.workspaceLoadMore('cursor');
    assert.deepEqual(calls, [true]);
    if (activeSection === 'library') {
      view.favoriteListFilter = 'local';
      view.workspaceLoadMore('cursor');
      view.libraryPanel = 'history';
      view.workspaceLoadMore('cursor');
      assert.deepEqual(calls, [true]);
    }
  }
});

test('short detail and preview content stays at the top as thumbnails and comments arrive', () => {
  // The layout of a short Scroll defaults to centered. Growing content must
  // not shift the action under a pending tap onto a preview thumbnail.
  for (const name of ['nativeDetailScroller', 'workspacePreviewScroller', 'nativeCommentsScroller',
    'nativePreviewsScroller', 'currentSearchScroller()', 'currentLibraryScroller()', 'currentHomeScroller()']) {
    const start = page.lastIndexOf('Scroll(this.' + name + ') {');
    assert.notEqual(start, -1, name);
    const indent = page.slice(page.lastIndexOf('\n', start) + 1, start);
    const end = page.indexOf('\n' + indent + '}', start);
    const attrs = page.slice(end, page.indexOf(';', end));
    assert.match(attrs, /\.align\(Alignment\.Top\)/, name);
  }
});
