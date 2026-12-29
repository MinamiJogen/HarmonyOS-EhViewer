import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Exercise the production HTML parser with synthetic thumbnails, without HTTP.
const source = readFileSync(new URL('../entry/src/main/ets/ehviewer/EhNative.ets', import.meta.url), 'utf8');
const start = source.indexOf('function parsePreviewPositionFromPageUrl(');
const end = source.indexOf('function buildPreviewPageUrl(', start);
assert.ok(start >= 0 && end > start);
const parse = vm.runInNewContext(stripTypeScriptTypes([
  source.match(/const PREVIEW_LINK_PATTERN[^;]+;/)[0],
  source.match(/const PAGE_URL_PATTERN[^;]+;/)[0],
  source.slice(start, end), 'parsePreviewItems'
].join('\n')), { EhUrl: { normalize: (_site, url) => new URL(url, 'https://example.test').href } });

const anchor = (index, content) => `<a href="/s/abcdef0123/456-${index}">${content}</a>`;
const geometry = item => [item.thumbWidth, item.thumbHeight, item.thumbOffsetX, item.thumbOffsetY];
const thumbnail = markup => parse(anchor(1, markup), 'test')[0];

test('standalone thumbnails use their own HTML dimensions, even with a sized wrapper or lazy source', () => {
  const image = thumbnail(`<div style="width:70px;height:100px">
    <img data-src="/wide.jpg" src="placeholder.gif" width="256" HEIGHT='148' />
  </div>`);
  assert.deepEqual(geometry(image), [256, 148, 0, 0]);
  assert.equal(image.thumbUrl, 'https://example.test/wide.jpg');
  assert.deepEqual(geometry(thumbnail('<img src="t.jpg" width = 90 height=130/>')), [90, 130, 0, 0]);
});

test('only explicit absolute dimensions count, leaving unknown axes for image metadata', () => {
  const image = thumbnail(`<img src="t.jpg" alt="width=900" data-width="600" data-height="800"
    style="max-width: 320px; width: 100%; min-height: 35px; height: auto">`);
  assert.deepEqual(geometry(image), [0, 0, 0, 0]);
  assert.deepEqual(geometry(thumbnail('<img src="t.jpg" style="height: 112px">')), [0, 112, 0, 0]);
  assert.deepEqual(geometry(thumbnail('<img src="t.jpg" width="150" height="96" style="width:100%">')),
    [150, 96, 0, 0]);
});

test('mixed sprite thumbnails retain each tile size, both shorthand offsets and page order', () => {
  const landscape = anchor(2, `<div style="width:85px;height:145px">
    <div title="Page 2: wide" style="max-width:100px;width:200px;height:107px;
      background:transparent url('/strip.jpg') -350px -80px no-repeat"></div>
    </div>`);
  const portrait = anchor(1, `<div title="Page 1: tall"
    style="width:90px;height:125px;background:url('/strip.jpg') no-repeat -260px 0"></div>`);
  const items = parse(landscape + portrait + landscape, 'test');
  assert.deepEqual(Array.from(items, item => item.pageLabel), ['1', '2']);
  assert.equal(items[0].thumbUrl, items[1].thumbUrl);
  assert.deepEqual(geometry(items[0]), [90, 125, 260, 0]);
  assert.deepEqual(geometry(items[1]), [200, 107, 350, 80]);
});

test('sprite positions ignore background size, padding and unrelated attributes', () => {
  const sprite = style => thumbnail(`<div style="width:156px;height:99px;${style};padding:12px"></div>`);
  for (const [style, x, y] of [
    ['background-image:url(strip.jpg);background-position: 0 -80px', 0, 80],
    ['background:url(strip.jpg) -240px 0 / 1024px 200px no-repeat', 240, 0],
    ['background:url(strip.jpg) -120px', 120, 0],
    ['background-image:url(strip.jpg);background-size:1024px 200px', 0, 0],
    ['background:url(strip.jpg) -100px 0;background-position:-200px -60px', 200, 60]
  ]) {
    assert.deepEqual(geometry(sprite(style)), [156, 99, x, y]);
  }
});
