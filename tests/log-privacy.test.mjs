import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = path => readFileSync(new URL('../entry/src/main/ets/' + path, import.meta.url), 'utf8');
const index = read('pages/Index.ets');
function method(name) {
  const start = index.indexOf('  private async ' + name + '(');
  assert.notEqual(start, -1, name);
  return index.slice(start, index.indexOf('\n  }', start) + 4);
}

const gallery = stripTypeScriptTypes(`new class {
  ${method('fetchGalleryListWithTimeout')}
  ${method('fetchGalleryListForUrl')}
}`);

for (const privateBrowsing of [false, true]) {
  test(`gallery logs exclude search URLs and WebView errors with private browsing ${privateBrowsing}`, async () => {
    const url = 'https://example.org/watched?f_search=private-query&key=secret';
    const events = [];
    const log = (...args) => events.push(args);
    const pending = new Promise(() => {});
    const empty = { items: [], requestUrl: url };
    const client = { fetchGalleryList: async () => empty };
    const page = vm.runInNewContext(gallery, {
      NativeEhClient: client, showcaseListUrl: value => value, GALLERY_LIST_TIMEOUT_MS: 500,
      DIAG_DOMAIN: 0, DIAG_TAG: 'EhIndex', hilog: { info: log, warn: log, error: log }
    });
    Object.assign(page, {
      privateBrowsing, siteMode: 'site', delay: () => pending, isWatchedGalleryUrl: () => true,
      watchedStoredTagNames: () => ['sensitive-tag'],
      primeWatchedSessionViaWebView: async () => { throw new Error('session=private-cookie ' + url); }
    });
    assert.equal(await page.fetchGalleryListWithTimeout(url), empty);
    assert.deepEqual(events, []);
    assert.equal(await page.fetchGalleryListForUrl(url), empty);
    assert.deepEqual(events, [[0, 'EhIndex', 'Watched session initialization failed']]);
    client.fetchGalleryList = () => pending;
    page.delay = () => Promise.resolve();
    await assert.rejects(page.fetchGalleryListWithTimeout(url), /列表请求超时/);
    assert.deepEqual(events.slice(1), [[0, 'EhIndex', 'Gallery list request timed out']]);
  });
}

test('request, notification and ability diagnostics never pass runtime payloads to HiLog', () => {
  for (const path of ['pages/Index.ets', 'ehviewer/EhNative.ets', 'entryability/EntryAbility.ets',
    'entrybackupability/EntryBackupAbility.ets']) {
    const source = read(path);
    assert.doesNotMatch(source, /\btestTag\b|\bconsole\.(log|debug|info|warn|error)\s*\(/, path);
    for (const [call] of source.matchAll(/\bhilog\.\w+\s*\([^;]*?\);/g)) {
      assert.match(call, /^hilog\.\w+\(\s*\w+\s*,\s*\w+\s*,\s*'[^'%]*'\s*\);$/, path + ' ' + call);
    }
  }
});
