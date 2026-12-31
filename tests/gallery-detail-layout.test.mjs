import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../entry/src/main/ets/pages/' + name + '.ets', import.meta.url), 'utf8');
const detail = read('gallery/GalleryDetailPage');
const index = read('Index');
function method(source, name) {
  const start = source.search(new RegExp('  private (?:async )?' + name + '\\('));
  assert.notEqual(start, -1, name);
  return source.slice(start, source.indexOf('\n  }', start) + 4);
}

test('rating and archive actions open the correct panels without submitting a request', async () => {
  assert.match(method(detail, 'HeaderBlock'), /this\.detail\.apiKey\.length > 0[^]*this\.onRate\(\)/);
  assert.match(method(index, 'NativeDetailCard'), /onRate:[^]*?this\.openRatingPanel\(\)/);
  assert.match(method(index, 'NativeDetailMetadata'), /this\.NativeDetailArchiveRow\(\)/);
  assert.match(method(index, 'NativeDetailArchiveRow'), /archiveUrl\.length > 0 && this\.hasDetailAccountCredential\(\)[^]*this\.openArchivePanel\(\)/);
  const handlers = ['hasDetailAccountCredential', 'ensureDetailAccountCredential', 'showDetailActionSheet',
    'openRatingPanel', 'openArchivePanel', 'loadArchiveList'].map(name => method(index, name)).join('\n');
  const requests = [];
  const page = vm.runInNewContext(stripTypeScriptTypes('new class {' + handlers + '}'), {
    DetailActionSheetPanel: { Rating: 'rating', Archive: 'archive' },
    NativeEhClient: { async fetchArchiveList(...args) {
      requests.push(args);
      return { items: [{ name: 'Original' }] };
    } }
  });
  Object.assign(page, { nativeDetail: { apiUid: -1, apiKey: '', rating: 4, gid: 21, token: 'sample',
    archiveUrl: 'archive' }, siteMode: 'e', toast() {}, detailSheetPresentation: 0, detailActionSheetVisible: false,
    archiveList: { items: [] } });
  page.openRatingPanel();
  await page.openArchivePanel();
  assert.equal(page.detailActionSheetVisible, false);
  Object.assign(page.nativeDetail, { apiUid: 42, apiKey: 'test', archiveUrl: '' });
  await page.openArchivePanel();
  assert.equal(page.detailActionSheetVisible, false);
  page.openRatingPanel();
  assert.equal(page.detailActionSheetPanel, 'rating');
  assert.equal(page.selectedRating, 4);
  assert.deepEqual(requests, []);
  page.nativeDetail.archiveUrl = 'archive';
  await page.openArchivePanel();
  await page.openArchivePanel();
  assert.equal(page.detailActionSheetPanel, 'archive');
  assert.deepEqual(requests, [['e', 'archive', 21, 'sample']]);
});

test('the left column starts with language and wraps complete values beside the action grid', () => {
  const card = method(index, 'NativeDetailCard');
  assert.match(card, /metadataContent: [^{}]+\{\s*this\.NativeDetailMetadata\(\)/);
  assert.match(card, /actionsContent: [^{}]+\{\s*this\.NativeDetailActions\(\)/);
  assert.doesNotMatch(card + detail, /LanguageRow|fineActionLabel|onFineAction|查看精翻/);
  const info = method(detail, 'InfoActionBlock').replace(/\s+/g, ' ');
  assert.match(info, /Row\([^)]+\) \{ Column\(\) \{ this\.metadataContent\(\); \} \.layoutWeight\(1\)/);
  assert.match(info, /\.alignItems\(HorizontalAlign\.Start\); .*this\.actionsContent\(\)/);
  assert.match(info, /\.alignItems\(VerticalAlign\.Top\)/);
  const block = method(index, 'NativeDetailMetadata');
  const labels = [...block.matchAll(/MetadataLine\('([^']+)'/g)].map(match => match[1]);
  assert.deepEqual(labels, ['语言', '可见性', '大小', '收藏数']);
  assert.ok(block.indexOf('NativeDetailTorrentRow()') > block.indexOf('收藏数'));
  const line = method(index, 'NativeDetailMetadataLine');
  assert.match(line, /wrap: FlexWrap\.Wrap/);
  assert.doesNotMatch(line.slice(line.indexOf('Text(value.length')), /maxLines|layoutWeight/);
  assert.match(line, /sys\.symbol\.chevron_right/);
  const labelWidth = Number(line.match(/Text\(label\)\s*\.width\((\d+)\)/)[1]);
  const valueWidth = Number(line.match(/minWidth: (\d+)/)[1]);
  // 10 vp page gutters, 12 vp card padding and gap, 168 vp action column.
  const available = width => width - 2 * (10 + 12) - 12 - 168;
  assert.ok(valueWidth <= available(320) && available(320) < labelWidth + valueWidth);
  assert.ok(available(380) >= labelWidth + valueWidth);
});

test('the Grok mark and translation action occupy the fourth square directly after download', () => {
  const actions = method(index, 'NativeDetailActions');
  assert.doesNotMatch(actions, /Torrent|openTorrentPanel/);
  assert.match(actions, /NativeDetailReadButton\(\).*?'书签'.*?'下载'.*?fineActionLabel\(\).*?fineActionSubtitle\(\).*?app\.media\.grok_mark.*?requestFineTranslation\(\)/s);
  assert.match(actions, /\.width\(168\)\s*\.height\(168\)/);
  const tile = method(index, 'NativeDetailSquareButton');
  assert.match(tile, /if \(imageIcon\)[^]*Image\(icon\)[^]*SymbolGlyph\(icon\)/);
  for (const label of ['title', 'subtitle']) assert.ok(tile.includes('Text(' + label + '())'));
  const [size, scale] = tile.match(/Text\(title\(\)\)\s*\.fontSize\(([\d.]+)\)\s*\.maxFontScale\(([\d.]+)\)/).slice(1).map(Number);
  assert.ok(size * scale * '重新精翻'.length <= (168 - 2 * 8 - 8) / 2);
});

test('the full Torrent row opens the list even at zero count, but only when a link exists', () => {
  const row = method(index, 'NativeDetailTorrentRow');
  assert.match(row, /\.width\('100%'\)\.height\(44\)/);
  const builder = row.replace(/Button\(\{[^}]+\}\) \{/, '{').replace(/\}\s*\.width/, '} button.width');
  const calls = [], lines = [];
  let click;
  const button = new Proxy({}, { get: (_, key) => value => {
    if (key === 'onClick') click = value;
    return button;
  } });
  const view = vm.runInNewContext(stripTypeScriptTypes('new class {' + method(index, 'nativeDetailMetadataKey') + builder + '}'),
    { button, Color: {} });
  view.hasDetailAccountCredential = () => false;
  view.nativeDetail = { language: 'Japanese', torrentCount: 0, torrentUrl: '' };
  view.NativeDetailMetadataLine = (...args) => lines.push(args);
  view.openTorrentPanel = () => calls.push(view.nativeDetail.torrentUrl);
  const keys = new Set();
  for (const [torrentUrl, torrentCount] of [['', 0], ['list', 0], ['list', 1], ['other', 1], ['', 1]]) {
    Object.assign(view.nativeDetail, { torrentUrl, torrentCount });
    keys.add(view.nativeDetailMetadataKey());
    click = undefined;
    view.NativeDetailTorrentRow();
    assert.deepEqual(lines.pop(), torrentUrl ? ['Torrent', torrentCount + ' 个', true] : ['Torrent', String(torrentCount)]);
    assert.equal(!!click, !!torrentUrl);
    click?.();
  }
  view.nativeDetail.language = 'Chinese';
  keys.add(view.nativeDetailMetadataKey());
  assert.equal(keys.size, 6);
  assert.deepEqual(calls, ['list', 'list', 'other']);
});
