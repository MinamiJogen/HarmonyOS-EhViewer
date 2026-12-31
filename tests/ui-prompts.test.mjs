import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const page = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');

function createIndex(...methods) {
  const body = methods.map(name => {
    const start = page.indexOf('\n  private ' + name + '(');
    assert.ok(start > 0, 'missing method ' + name);
    return page.slice(start, page.indexOf('\n  }', start) + 4);
  }).join('\n');
  const constants = page.match(/^const LOGIN_GATE_(?:DEFAULT|CLOUD_FAVORITE)_MESSAGE: string = .*;$/gm);
  const code = constants.join('\n') + '\nnew class {' + body + '}()';
  return vm.runInNewContext(stripTypeScriptTypes(code), {
    HOME_PAGE_WATCHED: 'watched', FAVORITE_FILTER_LOCAL: 'local', GallerySite: { E: 'e', EX: 'ex' }
  });
}

test('login gate explains restricted actions once and clears the previous reason for a normal sign-in', () => {
  const index = createIndex('showLoginPrompt', 'showCloudFavoriteLoginPrompt', 'showWatchedLoginPrompt',
    'openWatchedTagSheet', 'toggleSite', 'canUseNativeSite', 'shouldShowLoginGate');
  Object.assign(index, {
    siteMode: 'e', isReady: true, fullScreenWebUrl: '', hasCurrentSiteCredential: () => false,
    hasActiveReaderPage: () => false, resetNativeState() {}, resetMyRemoteState() {}, writeValue() {},
    toast() { assert.fail('duplicate toast over the login gate'); }
  });
  for (const [open, reason, keepSite] of [
    [() => index.showCloudFavoriteLoginPrompt(), /云端收藏.*本地收藏/, false],
    [() => index.showWatchedLoginPrompt(), /关注页/, true],
    [() => index.openWatchedTagSheet(), /关注标签/, true],
    [() => index.toggleSite('ex'), /里站.*EX Cookie/, false]
  ]) {
    index.loginGateVisible = false;
    open();
    assert.equal(index.shouldShowLoginGate(), true);
    assert.match(index.loginGateMessage, reason);
    assert.equal(index.loginGateKeepSiteOnDismiss, keepSite);
  }
  index.toggleSite('e');
  assert.equal(index.shouldShowLoginGate(), false);
  index.showLoginPrompt();
  assert.equal(index.loginGateMessage, '');
  assert.match(page, /if \(this\.loginGateMessage\.length > 0\) \{\s+Text\(this\.loginGateMessage\)/);
});

test('empty galleries distinguish missing subscriptions, no matches, local favorites and filtered results', () => {
  const index = createIndex('homeGalleryEmptyText', 'favoriteGalleryEmptyText', 'filterStatusText');
  index.homePage = 'watched';
  index.watchedStoredTagNames = () => [];
  assert.equal(index.homeGalleryEmptyText(), '暂无关注标签');
  index.watchedStoredTagNames = () => ['tag'];
  assert.equal(index.homeGalleryEmptyText(), '暂无匹配的画廊');
  index.favoriteListFilter = 'local';
  assert.equal(index.favoriteGalleryEmptyText(), '暂无本地收藏');
  index.homeFilteredCount = index.favoriteFilteredCount = 1;
  assert.equal(index.filterStatusText(1), '本地过滤已隐藏 1 个画廊');
  assert.equal(index.homeGalleryEmptyText(), '');
  assert.equal(index.favoriteGalleryEmptyText(), '');
  const waterfall = readFileSync(new URL('../entry/src/main/ets/components/GalleryWaterfallView.ets', import.meta.url), 'utf8');
  assert.match(waterfall, /if \(this.emptyText.length > 0\) \{\s*Text\(this.emptyText\)[^}]+\}\s*this.GalleryFooter\(\)/);
});
