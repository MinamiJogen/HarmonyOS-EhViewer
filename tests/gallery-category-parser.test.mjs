import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Exercise the production parser without platform imports or live galleries.
const source = readFileSync(new URL('../entry/src/main/ets/ehviewer/EhNative.ets', import.meta.url), 'utf8');
const api = vm.runInNewContext(stripTypeScriptTypes(
  source.slice(source.indexOf('const DOMAIN =')).replace(/^export /gm, '') +
  '\n({ NativeEhClient, parseGalleryListShell, parseGDataResponse, mergeGalleryListSummaries, ' +
  'createDetailFromSummary, mergeDetailHtml, parseTopList })'));

const link = (gid, title = 'Title') => `<a href="/g/${gid}/abcde01234/">${title}</a>`;
function list(html, gmetadata = []) {
  const { identities } = api.parseGalleryListShell(html, 'e');
  const summaries = api.parseGDataResponse(JSON.stringify({ gmetadata }), 'e', identities);
  return Array.from(api.mergeGalleryListSummaries('e', html, identities, summaries));
}

test('only the site category badge can classify fallback gallery rows', () => {
  const items = list(`<tr><td>${link(1, 'Non-H')}<div class="gt">Non-H</div>
    <div class="cn-title">Non-H</div><div data-class="cs">Non-H</div></td></tr>
    <tr><td><div class='badge cs small'>Non-H</div>${link(2)}</td></tr>
    <tr><td><div class="cn">Manga</div>${link(3, 'Non-H')}</td></tr>`);
  assert.deepEqual(items.map(item => item.categoryLabel), ['', 'Non-H', 'Manga']);
});

test('thumbnail cards never borrow the next category or cover, even between tables', () => {
  const items = list(`<table><tr><td><div class="cn">Non-H</div></td></tr></table>
    <div class="itg">
      <div class="gl1t"><div class="gl2t">${link(1)}</div></div>
      <div class="gl1t"><div class="gl2t">${link(2)}</div>
        <div class="gl3t"><img src="two.jpg"></div><div class="cn">Non-H</div></div>
      <div><div class="cs">Manga</div>${link(3)}</div>
    </div><table><tr><td>Footer</td></tr></table>`);
  assert.deepEqual(items.map(item => [item.categoryLabel, item.thumb]), [
    ['', ''], ['Non-H', 'two.jpg'], ['Manga', '']
  ]);
  const ambiguous = list(`<tr><td>${link(4)}${link(5)}<div class="cn">Non-H</div></td></tr>`);
  assert.deepEqual(ambiguous.map(item => item.categoryLabel), ['', '']);
});

test('a partial GData response keeps the category and link on the same gallery', () => {
  const items = list(`<tr><td>${link(1)}</td></tr><tr><td>${link(2)}</td></tr>`,
    [{ gid: 2, token: 'abcde01234', category: 'Non-H' }]);
  assert.equal(items[0].categoryLabel, '');
  assert.equal(items[1].categoryLabel, 'Non-H');
  assert.equal(items[1].detailUrl, 'https://e-hentai.org/g/2/abcde01234/');
});

test('detail category is scoped to gdc and never inherited by a different gallery', () => {
  const base = api.createDetailFromSummary(list(`<tr><td>${link(1)}</td></tr>`)[0]);
  const detail = html => api.mergeDetailHtml(base, html, 'e');
  assert.equal(detail('<div id="gdc"></div><div class="cn">Non-H</div>').categoryLabel, '');
  assert.equal(detail(`<div id='gdc'><a><div class="cs">Non-H</div></a></div>`).categoryLabel, 'Non-H');
  base.categoryLabel = 'Non-H';
  const changed = detail('var gid = 2; var token = "abcde01234"; var apiuid = 1; var apikey = "aa";');
  assert.equal(changed.gid, 2);
  assert.equal(changed.categoryLabel, '');
});

test('ranking metadata uses both gallery identifiers and accepts categories without thumbnails', () => {
  const detail = api.parseTopList(`<h2>Gallery</h2><p><a href="/toplist.php?tl=1">Today</a></p>
    <table><tr><td class="pso">1</td><td>${link(1)}</td></tr>
    <tr><td class="pso">2</td><td>${link(2)}</td></tr>
    <tr><td class="pso">3</td><td>${link(3, 'Non-H')}</td></tr></table>`, 'e');
  api.NativeEhClient.applyTopListSummaries(detail, [
    { gid: 2, token: 'abcde01234', thumb: 'two.jpg', categoryLabel: 'Manga' },
    { gid: 1, token: 'ABCDE01234', thumb: '', categoryLabel: 'Non-H' },
    { gid: 3, token: '1234567890', thumb: 'wrong.jpg', categoryLabel: 'Non-H' }
  ]);
  const rows = detail.groups[0].periods[0].entries;
  assert.deepEqual(Array.from(rows, item => [item.categoryLabel, item.thumb]), [
    ['Non-H', ''], ['Manga', 'two.jpg'], [undefined, '']
  ]);
});
