import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Run the production transform and gesture handlers. Native gesture arbitration
// and the rendered image still require a device.
const zoomSource = readFileSync(new URL('../entry/src/main/ets/reader/ReaderZoom.ets', import.meta.url), 'utf8');
const pageSource = readFileSync(new URL('../entry/src/main/ets/pages/reader/ReaderPage.ets', import.meta.url), 'utf8');
const methods = ['clearZoom', 'pageKey', 'resetInactiveZoom', 'updateFit', 'recordImageSize',
  'releaseZoom', 'releaseIfUnzoomed', 'handleTap'].map((name) => {
  const start = pageSource.indexOf(`  private ${name}(`);
  assert.notEqual(start, -1, `Missing reader method: ${name}`);
  const end = pageSource.indexOf('\n  }', start);
  return pageSource.slice(start, end + 4);
});
const Reader = vm.runInNewContext(stripTypeScriptTypes(`(() => {
  ${zoomSource.replace('export class', 'class')}
  return class Reader {
    zoom = new ReaderZoom();
    zoomedPage = '';
    imageReady = true;
    page = { pageIndex: 8, generation: 3 };
    getUIContext() { return { animateTo: (_options, mutate) => mutate() }; }
    ${methods.join('\n')}
  };
})()`), { Curve: { EaseOut: 'ease-out' } });

function createReader(width = 800, height = 1200) {
  const reader = new Reader();
  reader.zoom.setViewport(400, 600);
  reader.recordImageSize(width, height);
  return reader;
}

function position(zoom) {
  return [zoom.scale, zoom.x, zoom.y];
}

test('portrait spreads ignore sideways drift when panning a magnified half vertically', () => {
  for (const side of [-1, 1]) {
    const { zoom } = createReader();
    zoom.setViewport(380, 407);
    zoom.doubleTap(side > 0 ? 30 : 350, 204);
    for (const [dx, dy, expected] of [[86, -196, 0], [90, 90, 0], [64, 0, 0], [86, 15, side]]) {
      zoom.beginPan();
      zoom.pan(side * dx, dy);
      assert.equal(zoom.edgeDrag(side * dx, dy, false), expected);
    }
  }
});

test('vertical paging also requires the drag to favor its page axis', () => {
  const { zoom } = createReader(1200, 800);
  zoom.setViewport(380, 407);
  zoom.doubleTap(190, 364);
  zoom.beginPan();
  zoom.pan(160, -92);
  assert.equal(zoom.edgeDrag(160, -92, true), 0);
  zoom.beginPan();
  zoom.pan(20, -92);
  assert.equal(zoom.edgeDrag(20, -92, true), -1);
});

test('pinching follows the image point under the fingers, including after an earlier zoom', () => {
  const { zoom } = createReader();
  zoom.beginPinch(150, 400);
  zoom.pinch(2, 170, 390);
  assert.deepEqual(position(zoom), [2, 70, -110]);
  zoom.beginPinch(190, 310);
  zoom.pinch(1.5, 190, 310);
  assert.deepEqual(position(zoom), [3, 110, -170]);
  zoom.pinch(10, 190, 310);
  assert.equal(zoom.scale, 5);
  zoom.pinch(0.1, 150, 430);
  assert.deepEqual(position(zoom), [1, 0, 0]);
  assert.equal(zoom.isZoomed(), false);
});

test('pan offsets are cumulative within one gesture and never move the image out of view', () => {
  const { zoom } = createReader(1200, 600);
  zoom.beginPan();
  zoom.pan(40, 100);
  assert.deepEqual(position(zoom), [1, 0, 0]);
  zoom.doubleTap(200, 300);
  zoom.beginPan();
  zoom.pan(-30, 30);
  zoom.pan(-50, 20);
  assert.deepEqual(position(zoom), [2, -50, 0]);
  zoom.beginPan();
  zoom.pan(-1000, 1000);
  assert.deepEqual(position(zoom), [2, -200, 0]);
  zoom.pan(1000, -1000);
  assert.deepEqual(position(zoom), [2, 200, 0]);
});

test('tall images only pan vertically until the drawn image exceeds the viewport width', () => {
  const { zoom } = createReader(300, 1200);
  zoom.doubleTap(100, 450);
  assert.deepEqual(position(zoom), [2, 0, -150]);
  zoom.beginPan();
  zoom.pan(1000, 1000);
  assert.deepEqual(position(zoom), [2, 0, 300]);
  zoom.setViewport(600, 400);
  assert.deepEqual(position(zoom), [1, 0, 0]);
});

test('fill covers either axis regardless of pixel count, and switching to fit clears the pan', () => {
  for (const [w, h, scale, x, y] of [[80, 80, 1.5, 100, 0], [4000, 4000, 1.5, 100, 0],
    [200, 600, 2, 0, 300], [400, 600, 1, 0, 0]]) {
    const { zoom } = createReader(w, h);
    zoom.configure('0', '4', 150);
    assert.deepEqual(position(zoom), [scale, 0, 0]);
    zoom.beginPan();
    zoom.pan(2000, 2000);
    assert.deepEqual(position(zoom), [scale, x, y]);
    zoom.configure('3', '4', 150);
    assert.deepEqual(position(zoom), [1, 0, 0]);
  }
});

test('fill recalculates for a folded viewport and an asynchronously cropped page', () => {
  const { zoom } = createReader(800, 1200);
  zoom.configure('0', '4', 150);
  zoom.setViewport(600, 400);
  assert.ok(Math.abs(zoom.scale - 2.25) < 1e-9);
  zoom.setRenderedSize(800, 800);
  assert.equal(zoom.scale, 1.5);
  zoom.setViewport(300, 400);
  assert.equal(zoom.scale, 4 / 3);
});

test('fill mode reveals cropped areas while zoomed and resets on a fit change', () => {
  const reader = createReader(800, 800);
  reader.fitContain = false;
  reader.updateFit();
  const { zoom } = reader;
  assert.deepEqual(position(zoom), [1.5, 0, 0]);
  assert.equal(zoom.isZoomed(), false);
  zoom.doubleTap(200, 300);
  reader.zoomedPage = reader.pageKey();
  zoom.beginPan();
  zoom.pan(900, -800);
  assert.deepEqual(position(zoom), [3, 400, -300]);
  reader.recordImageSize(800, 800);
  zoom.setViewport(400, 600);
  assert.deepEqual(position(zoom), [3, 400, -300]);
  reader.fitContain = true;
  reader.updateFit();
  assert.deepEqual(position(zoom), [1, 0, 0]);
  assert.equal(reader.zoomedPage, '');
});

test('only single taps reach the reader and double taps lock and unlock paging', () => {
  const reader = createReader();
  const taps = [];
  reader.onPageTap = (x, y) => taps.push([x, y]);
  const event = { fingerList: [{ localX: 50, localY: 450 }] };
  reader.handleTap(event, false);
  reader.handleTap(event, true);
  assert.deepEqual(position(reader.zoom), [2, 150, -150]);
  assert.equal(reader.zoomedPage, reader.pageKey());
  reader.handleTap(event, true);
  assert.deepEqual(position(reader.zoom), [1, 0, 0]);
  assert.equal(reader.zoomedPage, '');
  reader.imageReady = false;
  reader.handleTap(event, true);
  assert.equal(reader.zoom.isZoomed(), false);
  assert.deepEqual(taps, [[50, 450]]);
});

test('cached pages reset on navigation and cannot unlock another page or generation', () => {
  const reader = createReader();
  reader.handleTap({ fingerInfos: [{ localX: 200, localY: 300 }] }, true);
  reader.clearZoom();
  reader.resetInactiveZoom();
  assert.deepEqual(position(reader.zoom), [1, 0, 0]);
  const next = createReader();
  next.page.generation++;
  reader.zoomedPage = next.pageKey();
  reader.releaseZoom();
  assert.equal(reader.zoomedPage, next.pageKey());
  reader.zoomedPage = reader.pageKey();
  reader.zoom.beginPinch(200, 300);
  reader.zoom.pinch(0.75, 200, 300);
  reader.releaseIfUnzoomed();
  assert.equal(reader.zoomedPage, '');
});
