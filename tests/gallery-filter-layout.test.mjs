import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Exercise the actual spacer, filter and HDS style builders. ArkUI renders the blur on device.
const read = name => readFileSync(new URL('../entry/src/main/ets/' + name + '.ets', import.meta.url), 'utf8');
const index = read('pages/Index');
function method(name) {
  const start = index.indexOf('  private ' + name + '(');
  assert.ok(start >= 0, name);
  return index.slice(start, index.indexOf('\n  }', start) + 4);
}
const constants = (read('constants/AppConstants') + '\n' + index).split('\n')
  .filter(line => /^(export )?const (NAV_|HOME_PAGE_|MY_PAGE_|HDS_.*TITLE_BAR_HEIGHT|TITLE_BAR_|TOP_LIST_TITLE_BAR_CLEARANCE|APP_UPDATE_BANNER_GAP|SEARCH_TITLE_BAR_BOTTOM_HEIGHT|DOWNLOAD_TITLE_BAR_BOTTOM_HEIGHT)/.test(line))
  .join('\n').replace(/^export /gm, '');
// Run the actual List builder, including its spacing, conditional first item and content offset.
const profile = method('MySection')
  .replace(/List\((.+)\) \{/, 'List($1, () => {')
  .replace(/^    }(\s*\.)/m, '})$1')
  .replaceAll('ListItem() {', '{')
  .replace('Column() {}', 'Column()');
const methods = ['isMySubPage', 'shouldShowNativeTitleBarBack', 'isPrimaryTitlePage', 'currentTitleBarHeight',
  'shouldShowTopListTitleSegment', 'shouldShowSearchTitleBarInput', 'titleBarStyleOptions', 'pageContentStartOffset',
  'shouldUsePageContentStartSpacer', 'pageContentContainerStartOffset', 'pageContentStartSpacerHeight',
  'PageContentStartSpacer', 'TopListContentStartSpacer', 'shouldShowAppUpdateBanner', 'appUpdateBannerClearance',
  'galleryFilterTopMargin', 'LocalFilterStatusCard', 'filterStatusText'].map(method).concat(profile).join('\n');

function createPage() {
  const ui = {};
  function node(key, text) {
    const props = ui[key] = { text };
    const chain = new Proxy({}, { get: (_, name) => value => { props[name] = value; return chain; } });
    return chain;
  }
  const page = vm.runInNewContext(stripTypeScriptTypes(constants + '\nnew class {\n' + methods + '\n}()'), {
    Text: text => node('card', text), Blank: () => node('spacer'), feedbackTransition: () => 'feedback',
    List(options, build) {
      delete ui.spacer;
      const list = node('list');
      ui.list.space = options.space;
      build();
      return list;
    },
    Column: () => node('spacer'), BarState: {}, EdgeEffect: {},
    $$this: {}, SheetMode: {}, SheetSize: {}, SheetType: {}, IMMERSIVE_SHEET_MATERIAL: {},
    HdsScrollEffectType: { IMMERSIVE_GRADIENT_BLUR: 'immersive', GRADIENT_BLUR: 'normal' },
    hdsMaterial: { MaterialType: { ADAPTIVE: 1 }, MaterialLevel: { ADAPTIVE: 1 } },
    BlurStrategy: { ENABLE: true }, $r: name => name
  });
  Object.assign(page, {
    nativeViewMode: 'list', myPage: 'main', activeSection: 0, systemSafeTop: 40, topListDetail: { groups: [{}] },
    profileSidePadding: () => 10, pageContentEndOffset: () => 0, MyDrawerCard() {},
    bottomSheetWidth: () => '100%', MangaModelContent() {},
    MyBrandHeader() { ui.brandTop = ui.spacer ? ui.spacer.height + ui.list.space : 0; },
    hasTagSearchReturnDetail: () => false, isRouteSearchBackAvailable: () => !!page.back,
    hasVisibleNativeSubPage: () => false, shouldShowNativeRouteLoading: () => false,
    canUseNativeSite: () => true, shouldShowDownloadTitleSegment: () => false, titleBarIconSurfaceStyle: () => ({})
  });
  const count = () => page.hidden;
  function render() {
    delete ui.card;
    delete ui.spacer;
    page.PageContentStartSpacer(12, page.activeSection === 0);
    page.LocalFilterStatusCard(count, true);
    const start = page.pageContentContainerStartOffset() + (ui.spacer ? ui.spacer.height + 12 : 0);
    return start + (ui.card?.margin.top ?? 0);
  }
  return { page, render, ui };
}

test('profile keeps its first item clear of both HDS title masks without doubling the list gap', () => {
  const { page, ui } = createPage();
  page.activeSection = 2;
  for (const systemSafeTop of [0, 24, 49, 72]) {
    page.systemSafeTop = systemSafeTop;
    for (const back of [false, true, false]) {
      page.back = back;
      page.MySection();
      assert.equal(page.isPrimaryTitlePage(), !back);
      assert.equal(ui.list.space, 16);
      assert.equal(!!ui.spacer, !back);
      const title = systemSafeTop + page.currentTitleBarHeight();
      assert.equal(ui.list.contentStartOffset, back ? title : 0);
      const style = page.titleBarStyleOptions();
      assert.equal(style.scrollEffectOpts.scrollEffectType, back ? 'normal' : 'immersive');
      for (const state of [style.originalStyle, style.scrollEffectStyle]) {
        const mask = state.backgroundStyle.maskExtraHeight;
        assert.equal(mask > 0, !back);
        assert.equal(ui.list.contentStartOffset + ui.brandTop, title + mask);
      }
    }
  }
});

test('the first filter card clears the full HDS mask, then releases all its space at zero', () => {
  const { page, render, ui } = createPage();
  for (const [activeSection, homePage, back, myPage] of [
    [0, 'default'], [0, 'popular'], [0, 'watched'], [1], [1, '', true], [2, '', false, 'favorites']
  ]) {
    Object.assign(page, { activeSection, homePage, back, myPage: myPage ?? 'main' });
    for (const systemSafeTop of [0, 24, 49, 72]) {
      page.systemSafeTop = systemSafeTop;
      const title = page.pageContentStartOffset();
      const style = page.titleBarStyleOptions();
      const mask = style.originalStyle.backgroundStyle.maskExtraHeight;
      assert.equal(mask, style.scrollEffectStyle.backgroundStyle.maskExtraHeight);
      for (const hidden of [0, 1, 37, 0]) {
        page.hidden = hidden;
        assert.equal(render(), title + (hidden ? mask + 8 : 0));
        if (hidden) {
          assert.equal(ui.card.text, '本地过滤已隐藏 ' + hidden + ' 个画廊');
          assert.equal(ui.card.transition, 'feedback');
        } else {
          assert.equal(ui.card, undefined);
        }
      }
    }
  }
});

test('the home banner and filter reuse the same inset as the banner appears, resizes and closes', () => {
  const { page, render } = createPage();
  for (const height of [0, 18, 100, 52, 0]) {
    page.homeUpdateRelease = height ? {} : undefined;
    page.updateBannerHeight = height;
    const reserved = page.appUpdateBannerClearance();
    const mask = page.titleBarStyleOptions().originalStyle.backgroundStyle.maskExtraHeight;
    page.hidden = 2;
    assert.equal(render(), page.pageContentStartOffset() + Math.max(reserved, mask + 8));
    page.hidden = 0;
    assert.equal(render(), page.pageContentStartOffset() + reserved);
  }
});

test('ranking and native cards follow other controls without a second title inset', () => {
  const { page, ui } = createPage();
  page.homePage = 'top';
  page.TopListContentStartSpacer();
  const mask = page.titleBarStyleOptions().originalStyle.backgroundStyle.maskExtraHeight;
  assert.ok(ui.spacer.height >= page.pageContentStartOffset() + mask);
  page.LocalFilterStatusCard(() => 7);
  assert.equal(ui.card.margin.top, 0);
  assert.match(method('HomeSectionContent'), /PageContentStartSpacer\(12, true\)/);
  for (const [route, key, first] of [
    ['HomeGalleryRouteContent', 'home', true], ['FavoriteGalleryRoute', 'favorite', true],
    ['SearchResultsRoute', 'search', true], ['TopListContent', 'topListGallery', false], ['NativeSection', 'native', false]
  ]) {
    const call = 'this.LocalFilterStatusCard((): number => this.' + key + 'FilteredCount' + (first ? ', true' : '') + ');';
    assert.ok(method(route).includes(call), route);
  }
});
