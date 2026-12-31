import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Run the production filter handlers, Preferences accessors and URL builder.
// Only the synchronous Preferences boundary and surrounding UI are simulated.
const read = path => readFileSync(new URL('../entry/src/main/ets/' + path, import.meta.url), 'utf8');
const source = read('pages/Index.ets');
const constants = read('constants/AppConstants.ets');
const routes = read('navigation/AppRoutes.ets');
const records = read('utils/RecordUtils.ets');

function method(name) {
  const start = source.search(new RegExp('\\n  (?:private )?(?:async )?' + name + '\\('));
  assert.notEqual(start, -1, 'Missing method ' + name);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}
const fields = source.slice(source.indexOf('  @State private searchMode:'), source.indexOf('  @State private tagTranslationsLoaded:'))
  .replace(/@State |@Watch\('[^']*'\) /g, '');
const definitions = [
  ...constants.split('\n').filter(line => /^export const (?:SEARCH_MODE_[A-Z]+: string|SEARCH_ADV_FLAG_\w+|CATEGORY_ALL):?/.test(line)),
  ...['SEARCH_MODE_OPTIONS', 'SEARCH_ADVANCED_FLAG_OPTIONS'].map(name => {
    const start = constants.indexOf('export const ' + name + ':');
    return constants.slice(start, constants.indexOf('\n];', start) + 3);
  }),
  source.split('\n').find(line => line.startsWith('const SEARCH_FILTER_SETTINGS_KEY:')),
  records, routes.slice(routes.indexOf('export function readRouteString('), routes.indexOf('export function createBaseRouteParams('))
].join('\n').replace(/^export /gm, '');
const names = [
  'readString', 'writeValue', 'parseSearchFilterSettings', 'applySearchFilterSettings',
  'refreshSearchFilterSettings', 'writeSearchFilterSettings', 'saveSearchFilterSetting',
  'currentSearchAdvancedFlagsDefault', 'currentSearchAdvancedFlags', 'applySearchAdvancedFlags',
  'applySelectedSearchAdvancedFlagIndexes', 'setSearchAdvancedEnabled', 'setSearchNumericFilter',
  'normalizeSearchMode', 'setSearchMode', 'applySearchModeByIndex', 'normalizeCategoryMask',
  'toggleSearchCategoryFromSheet', 'canApplySearchFilters', 'resetSearchFilters',
  'normalizeNumericInput', 'appendQueryParam', 'buildAdvancedSearchUrlFor',
  'applyQuickSearch', 'applyRouteSearchParams', 'onPageShow'
];
const { Page, key } = vm.runInNewContext(stripTypeScriptTypes(`(() => {
  ${definitions}
  return { key: SEARCH_FILTER_SETTINGS_KEY, Page: class {
    ${fields}
    ${names.map(method).join('\n')}
  } };
})()`), {
  EhUrl: { host: () => 'https://example.test/', watched: () => 'https://example.test/watched' },
  GallerySite: { E: 'e', EX: 'ex' }, ROUTE_SEARCH_ACTIVE: '1', NAV_SEARCH: 1, MY_PAGE_MAIN: 'main'
});

function fixture(raw = '') {
  let durable = raw;
  let flushes = 0;
  function createPage(route) {
    let staged;
    const noop = () => {};
    const page = Object.assign(new Page(), {
      routeSearchUrl: '', clearMyNavigationPath: noop, hideSearchSuggestionOverlay: noop,
      toggleSite: noop, setNativeQuery: noop, searchNative: noop, toast: assert.fail,
      refreshSessionSettings: noop, loadReaderSettings: noop, applyPendingDownloadRouteEvent: noop,
      refreshReaderInput: noop, refreshHandoff: noop, consumeWorkspaceAction: noop,
      loadLibrarySettings: noop, loadDownloadLibrarySettings: noop,
      refreshPrivacySettingsFromStore: noop, loadReaderProgressSettings: noop, refreshPersistedCookieState: noop,
      applyReaderWindowState: noop, syncDownloadStateFromDatabase: noop, updateDownloadStatePolling: noop,
      requireAppUnlockIfNeeded: noop
    });
    if (route) page.applyRouteSearchParams(route);
    page.settingsStore = {
      getSync(k, fallback) { assert.equal(k, key); return durable || fallback; },
      putSync(k, value) { assert.equal(k, key); staged = value; },
      flushSync() { durable = staged; flushes++; }
    };
    page.refreshSearchFilterSettings();
    return page;
  }
  return { createPage, flushes: () => flushes, snapshot: () => durable };
}

function state(page) {
  return [page.searchMode, page.searchCategoryMask, page.searchAdvancedEnabled, page.currentSearchAdvancedFlags(),
    page.searchMinRating, page.searchPageFrom, page.searchPageTo];
}
const defaults = ['normal', 1023, true, 3, '', '', ''];

test('startup restores settings after opening Preferences and before routing', () => {
  const body = method('loadState');
  assert.match(body, /await this\.ensureStore\(\);[\s\S]*this\.refreshSearchFilterSettings\(\);[\s\S]*this\.applyRouteParams\(/);
});

test('all sheet fields persist before Apply and survive a fresh page with no search query stored', () => {
  const { createPage, flushes, snapshot } = fixture();
  const page = createPage();
  assert.deepEqual(state(page), defaults);
  page.applySearchModeByIndex(1);
  page.toggleSearchCategoryFromSheet(1);
  page.applySelectedSearchAdvancedFlagIndexes([2, 7, 9]);
  page.setSearchNumericFilter('minRating', '4');
  page.setSearchNumericFilter('pageFrom', '23');
  page.setSearchNumericFilter('pageTo', '100');
  assert.equal(flushes(), 6);
  assert.equal('query' in JSON.parse(snapshot()), false);
  const restarted = createPage();
  assert.deepEqual(state(restarted), ['watched', 1022, true, 644, '4', '23', '100']);
  const url = new URL(restarted.buildAdvancedSearchUrlFor(restarted.searchMode, ''));
  assert.equal(url.pathname, '/watched');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    f_cats: '1', advsearch: '1', f_sdesc: 'on', f_sfl: 'on', f_sft: 'on',
    f_sr: 'on', f_srdd: '4', f_sp: 'on', f_spf: '23', f_spt: '100'
  });
});

test('disabling advanced search preserves its values and clearing individual fields and all flags sticks', () => {
  const { createPage } = fixture();
  const page = createPage();
  page.applySelectedSearchAdvancedFlagIndexes(Array.from({ length: 10 }, (_, i) => i));
  page.setSearchNumericFilter('pageTo', '30');
  page.setSearchAdvancedEnabled(false);
  const disabled = createPage();
  assert.deepEqual(state(disabled), ['normal', 1023, false, 1023, '', '', '30']);
  assert.equal(disabled.buildAdvancedSearchUrlFor('normal', ''), 'https://example.test/');
  disabled.setSearchAdvancedEnabled(true);
  disabled.applySelectedSearchAdvancedFlagIndexes([]);
  disabled.setSearchNumericFilter('pageTo', '');
  assert.deepEqual(state(createPage()), ['normal', 1023, true, 0, '', '', '']);
});

test('an empty category draft does not replace the last valid mask and reset restores all defaults in one flush', () => {
  const { createPage, flushes } = fixture();
  const page = createPage();
  for (let i = 0; i < 10; i++) page.toggleSearchCategoryFromSheet(1 << i);
  assert.equal(page.canApplySearchFilters(), false);
  page.setSearchAdvancedEnabled(false);
  page.setSearchNumericFilter('pageFrom', '2');
  assert.deepEqual(state(createPage()), ['normal', 512, false, 3, '', '2', '']);
  const before = flushes();
  page.resetSearchFilters();
  assert.equal(flushes(), before + 1);
  assert.deepEqual(state(createPage()), defaults);
});

test('pushed overrides stay temporary and an explicit edit synchronizes to the underlying page on return', () => {
  const { createPage, flushes } = fixture();
  const home = createPage();
  home.applySearchModeByIndex(1);
  home.setSearchNumericFilter('minRating', '3');
  const pushed = createPage({
    searchRoute: '1', searchUrl: 'https://example.test/temp', searchMode: 'tag',
    searchCategoryMask: '16', searchAdvancedFlags: '0', searchAdvancedEnabled: '0', searchPageTo: '90'
  });
  pushed.onPageShow();
  assert.deepEqual(state(pushed), ['tag', 16, false, 0, '', '', '90']);
  assert.equal(flushes(), 2);
  pushed.setSearchNumericFilter('pageFrom', '50');
  home.onPageShow();
  assert.deepEqual(state(home), ['watched', 1023, true, 3, '3', '50', '']);
  assert.deepEqual(state(createPage()), state(home));
});

test('a quick search and native control echoes do not overwrite user defaults', () => {
  const { createPage, flushes } = fixture();
  const page = createPage();
  page.setSearchNumericFilter('pageFrom', '11');
  page.applyQuickSearch({ mode: 'uploader', category: 4, advancedEnabled: false, advancedFlags: 8,
    minRating: '5', pageFrom: '50', pageTo: '80' });
  page.setSearchAdvancedEnabled(false);
  page.applySelectedSearchAdvancedFlagIndexes([3]);
  page.setSearchNumericFilter('minRating', '5');
  page.onPageShow();
  assert.deepEqual(state(page), ['uploader', 4, false, 8, '5', '50', '80']);
  assert.equal(flushes(), 1);
  assert.deepEqual(state(createPage()), ['normal', 1023, true, 3, '', '11', '']);
});

test('missing or damaged settings recover to defaults and accept new edits', () => {
  for (const raw of ['', '{', '[]', 'null', '{"mode":"invalid","category":0,"pageFrom":"bad"}']) {
    const { createPage } = fixture(raw);
    const page = createPage();
    assert.deepEqual(state(page), defaults);
    page.setSearchNumericFilter('minRating', '2');
    assert.equal(createPage().searchMinRating, '2');
  }
});
