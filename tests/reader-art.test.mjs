import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = path => readFileSync(new URL('../entry/src/main/ets/' + path + '.ets', import.meta.url), 'utf8');
const code = name => read('reader/' + name).replace(/^import .*$/gm, '').replace(/^export /gm, '')
  .replace(/^@Concurrent$/gm, '');
const artCode = stripTypeScriptTypes(['ReaderLayout', 'ReaderPixelFilter', 'ReaderArt'].map(code).join('\n') +
  '\n({prepareReaderArt, ReaderLayout, releaseReaderMap})');
const tone = vm.runInNewContext(stripTypeScriptTypes(['ReaderLayout', 'ReaderPixelFilter', 'ReaderArt']
  .map(code).join('\n') + '\n({readerToneFilter, ReaderLayout, filterReaderPixels})'), {
  ColorFilter: class { constructor(matrix) { this.matrix = matrix; } }
});
function displayed(rgba, options, hdr = false) {
  const filter = tone.readerToneFilter(Object.assign(new tone.ReaderLayout(), options), hdr);
  if (!filter) return [...rgba];
  const coefficients = filter.matrix;
  return [...rgba].map((_, c) => Math.max(0, Math.min(255, Math.round(
    rgba.reduce((v, x, k) => v + x * coefficients[5 * c + k], coefficients[5 * c + 4])
  ))));
}

test('instant SDR matrix matches CPU tone math, preserves alpha and never re-applies HDR tone', () => {
  for (const [b,c,e] of [[0,0,0],[15,0,0],[0,40,0],[0,0,-100],[-20,50,100],[60,-80,-200]]) {
    const pixel = new Uint8Array([25,100,219,255]);
    const options = { brightness: b, contrast: c, exposure: e };
    const cpu = new Uint8Array(tone.filterReaderPixels(pixel.buffer,1,1,false,b,c,e,0,false), 8);
    assert.deepEqual(displayed(pixel, options), [...cpu]);
    assert.deepEqual(displayed(pixel, options, true), [...pixel]);
  }
  assert.match(page, /\.colorFilter\(readerToneFilter\(this\.layout\)\)/);
  assert.match(page, /\.colorFilter\(readerToneFilter\(this\.layout, this\.enhancedHdr\)\)/);
});

// Run the actual image queue, pixel math and fallback logic. Only ImageKit,
// CoreVision, public file access and the task-pool transport are mocked.
function pipeline({ width = 80, height = 80, frames = 1, bgra = false, sr = 'ok', hdr = true, border = 0 } = {}) {
  const log = [], maps = [], messages = [];
  const [left, top, right, bottom] = Array.isArray(border) ? border : Array(4).fill(border);
  function map(w, h, pixelFormat, data) {
    const info = { size: { width: w, height: h }, pixelFormat, isHdr: false };
    const bitmap = {
      data, released: 0, getImageInfoSync: () => info,
      async readPixelsToBuffer(buffer) {
        const bytes = new Uint8Array(buffer);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const margin = x < left || y < top || x >= w - right || y >= h - bottom;
          bytes.set(margin ? [255, 255, 255, 255] : (bgra ? [30, 55, 90, 255] : [90, 55, 30, 255]), (y * w + x) * 4);
        }
      },
      async release() { this.released++; }, async clone() { return map(w, h, pixelFormat, data); },
      setColorSpace(color) { assert.equal(color, 'hlg'); },
      async setMetadata() { info.isHdr = hdr; }
    };
    maps.push(bitmap);
    return bitmap;
  }
  const source = {
    async getFrameCount() { return frames; },
    async getImageInfo() { return { size: { width, height } }; },
    async createPixelMap({ desiredSize: { width, height } }) {
      log.push(['decode', width, height]);
      return map(width, height, bgra ? 'bgra' : 'rgba');
    },
    async release() { log.push('source released'); }
  };
  const engine = {
    async process({ inputData: { pixelMap } }) {
      const { width, height } = pixelMap.getImageInfoSync().size;
      if (sr === 'noop') return { pixelMap };
      if (sr === 'error') throw new Error('unavailable');
      return { pixelMap: map(width * 2, height * 2, 'rgba') };
    },
    async destroy() { log.push('engine released'); }
  };
  const api = vm.runInNewContext(artCode, {
    fileIo: {
      OpenMode: { READ_ONLY: 1 },
      async open(uri, mode) { log.push(['open', uri, mode]); return { fd: 12 }; },
      async close() { log.push('file closed'); }
    },
    image: {
      createImageSource(fd) { assert.equal(fd, 12); return source; },
      PixelMapFormat: { RGBA_8888: 'rgba', BGRA_8888: 'bgra', RGBA_1010102: 'hlg' },
      AllocatorType: { DMA: 'dma', SHARE_MEMORY: 'shared' }, HdrMetadataKey: {}, HdrMetadataType: {},
      async createPixelMapUsingAllocator(bytes, { size, pixelFormat }, allocator) {
        assert.equal(allocator, pixelFormat === 'hlg' ? 'dma' : 'shared');
        return map(size.width, size.height, pixelFormat, bytes);
      }
    },
    canIUse: () => sr !== 'unsupported',
    imageSuperResolution: { ImageSRAnalyzer: { create: async () => engine } },
    taskpool: {
      Task: class { constructor(fn, ...args) { this.run = () => fn(...args); } },
      execute: async job => job.run()
    },
    colorSpaceManager: { ColorSpace: { BT2020_HLG: 'hlg' }, create: c => c }
  });
  return {
    log, messages, maps,
    run: (settings, visible = () => true) => api.prepareReaderArt('file://docs/storage/My%20Book/01.jpg',
      Object.assign(new api.ReaderLayout(), settings), visible, value => messages.push(value))
  };
}

test('public book URI stays intact, RGB/BGRA both render adjustments with a cropped border', async () => {
  for (const bgra of [true, false]) {
    const p = pipeline({ bgra, border: 8 });
    const options = { crop: true, brightness: 10, exposure: 100, contrast: -50, sharpness: 20 };
    const result = await p.run(options);
    assert.deepEqual(p.log[0], ['open', 'file://docs/storage/My%20Book/01.jpg', 1]);
    assert.deepEqual(p.log.slice(-2), ['source released', 'file closed']);
    assert.equal(result.naturalWidth, 68);
    assert.equal(result.naturalHeight, 68);
    const pixels = new Uint8Array(result.bitmap.data, 4 * (8 * 68 + 8), 4);
    assert.deepEqual([...pixels], [90, 55, 30, 255]);
    assert.deepEqual(displayed(pixels, options), [169, 134, 109, 255]);
    assert.equal(result.hdr, false);
    assert.deepEqual(p.messages, []);
    assert.deepEqual(p.maps.map(m => m.released), [1, 0]);
  }
});

test('HDR metadata is verified, failed metadata only drops HDR and retains SDR adjustments', async () => {
  for (const hdr of [true, false]) {
    const p = pipeline({ hdr });
    const result = await p.run({ brightness: 20, sharpness: 10, hdr: true });
    assert.equal(result.hdr, hdr);
    assert.equal(result.bitmap.getImageInfoSync().pixelFormat, hdr ? 'hlg' : 'rgba');
    if (!hdr) {
      assert.match(p.messages.join(' '), /HDR/);
      assert.deepEqual(displayed(new Uint8Array(result.bitmap.data, 0, 4), { brightness: 20 }), [120, 85, 60, 255]);
      assert.deepEqual(p.maps.map(m => m.released), [1, 1, 0]);
    }
  }
});

test('asymmetric crop origins stay relative to the source even after SR and fallback from HDR', async () => {
  for (const hdr of [true, false]) {
    const p = pipeline({ width: 100, height: 80, border: [12, 18, 6, 4], hdr });
    const result = await p.run({ crop: true, superResolution: true, hdr: true });
    // 200 x 160 bitmap, with a 2 px safety gutter on each cropped edge.
    assert.deepEqual({ ...result.crop }, { left: 10 / 200, top: 16 / 160, width: 186 / 200, height: 142 / 160 });
    assert.equal(result.bitmap.data.byteLength, 186 * 142 * 4);
    assert.equal(result.naturalWidth, 93);
    assert.equal(result.naturalHeight, 71);
    assert.equal(result.hdr, hdr);
  }
  const full = await pipeline().run({ crop: true, sharpness: 20 });
  assert.equal(full.crop, undefined);
  assert.equal(full.bitmap.data.byteLength, 80 * 80 * 4);
});

test('a 1200x1800 source is enhanced within the input budget and keeps its source dimensions', async () => {
  const p = pipeline({ width: 1200, height: 1800 });
  const result = await p.run({ superResolution: true });
  const [, w, h] = p.log[1];
  assert.ok(w * h <= 1800000);
  assert.ok(result.bitmap.getImageInfoSync().size.width > 1200);
  assert.deepEqual([result.naturalWidth, result.naturalHeight], [1200, 1800]);
  assert.deepEqual(p.messages, []);
  assert.ok(p.log.includes('engine released'));
  assert.deepEqual(p.maps.map(m => m.released), [1, 1, 0]);
});

test('an unsupported, unchanged or failed SR result never replaces the original or blocks another filter', async () => {
  for (const sr of ['noop', 'error', 'unsupported']) {
    const p = pipeline({ sr });
    const result = await p.run({ superResolution: true, exposure: 100, sharpness: 10 });
    assert.equal(result.naturalWidth, 80);
    assert.deepEqual(displayed(new Uint8Array(result.bitmap.data, 0, 4), { exposure: 100 }), [180, 110, 60, 255]);
    assert.match(p.messages.join(' '), /超分/);
    assert.ok(p.maps.every(m => m.released === (m === result.bitmap ? 0 : 1)));
  }
});

test('no detectable margin, animations and abandoned requests use the original and release temporary resources', async () => {
  const flat = pipeline();
  assert.equal(await flat.run({ crop: true }), undefined);
  assert.match(flat.messages.join(' '), /黑白边/);
  assert.ok(flat.maps.every(m => m.released === 1));
  const animated = pipeline({ frames: 2 });
  assert.equal(await animated.run({ exposure: 20 }), undefined);
  assert.match(animated.messages.join(' '), /动图/);
  assert.deepEqual(animated.log.slice(-2), ['source released', 'file closed']);
  const cancelled = pipeline();
  assert.equal(await cancelled.run({ hdr: true }, () => cancelled.maps.length === 0), undefined);
  assert.ok(cancelled.maps.every(m => m.released === 1));
  assert.equal(cancelled.log.at(-1), 'file closed');
});

// Execute the actual image slot watchers with deterministic timers and jobs.
const page = read('pages/reader/ReaderPage').split('struct ReaderImagePage {')[1];
const methods = ['pageKey', 'onSelectionChanged', 'onLayoutChange', 'scheduleArt', 'cancelArt', 'dropArt',
  'aboutToAppear', 'aboutToDisappear',
  'displayArt', 'showArtFeedback', 'canDisplayHdr', 'releaseZoom', 'releaseIfUnzoomed', 'handleTap'].map(name => {
  const start = page.search(new RegExp('  (?:private )?' + name + '\\('));
  assert.ok(start >= 0, name);
  return page.slice(start, page.indexOf('\n  }', start) + 4);
});
const enabled = code('ReaderArt').split('function readerEffectsEnabled')[1].split('\n}')[0];
const viewer = stripTypeScriptTypes(`
  ${code('ReaderLayout')}
  ${code('ReaderZoom')}
  function readerEffectsEnabled${enabled}
  }
  new class {
    layout = new ReaderLayout();
    zoom = new ReaderZoom();
    page = { pageIndex: 2, generation: 1 };
    originalWidth = 800; originalHeight = 1200;
    selected = true; imageReady = true; renderToken = 0; zoomedPage = '';
    fitContain = true; loadGeneration = 1;
    startLoad() {} stopProgressTicker() {} stopRenderRetryTimer() {}
    getUIContext() {
      return { vp2px: n => 2 * n, animateTo: (_, mutate) => mutate(), getWindowName: () => 'reader' };
    }
    ${methods.join('\n')}
  }()
`);
const tick = () => new Promise(resolve => setImmediate(resolve));
function slot({ screenHdr = true } = {}) {
  const jobs = [], timers = new Map(), released = [];
  let timer = 0;
  const view = vm.runInNewContext(viewer, {
    Curve: { EaseOut: 1 },
    setTimeout: (fn, delay) => { timers.set(++timer, { fn, delay }); return timer; },
    clearTimeout: key => timers.delete(key),
    window: { findWindow: () => ({ getWindowProperties: () => ({ displayId: 1 }) }) },
    hdrCapability: { HDRFormat: { NONE: 0 } },
    display: { getDisplayByIdSync: () => ({ hdrFormats: [screenHdr ? 1 : 0] }) },
    prepareReaderArt: (uri, options, visible, status) =>
      new Promise(resolve => jobs.push({ options, visible, status, resolve })),
    releaseReaderMap: bitmap => released.push(bitmap)
  });
  view.zoom.setViewport(400, 600);
  view.zoom.setImage(800, 1200);
  view.onLayoutChange();
  return {
    view, jobs, released,
    change(patch) { Object.assign(view.layout, patch); view.onLayoutChange(); },
    fire(ms) {
      for (const [id, { fn, delay }] of [...timers]) if (delay === ms) {
        timers.delete(id);
        fn();
      }
    }
  };
}
const art = (bitmap, naturalWidth = 800, naturalHeight = 1200) =>
  ({ bitmap, naturalWidth, naturalHeight, hdr: false });

test('SDR tone changes bypass the queue and reuse sharpened output, even during an existing render', async () => {
  const { view, jobs, change, fire } = slot();
  change({ brightness: 5, contrast: -15, exposure: 30 });
  fire(110);
  assert.equal(jobs.length, 0);
  change({ sharpness: 20 });
  fire(110);
  change({ brightness: 40 });
  assert.equal(jobs[0].visible(), true);
  jobs[0].resolve(art('sharp'));
  await tick();
  change({ contrast: 40, exposure: 100 });
  fire(110);
  assert.equal(view.enhanced, 'sharp');
  assert.equal(jobs.length, 1);
  change({ hdr: true });
  fire(110);
  change({ brightness: 25 });
  fire(110);
  assert.equal(jobs.length, 3);
  assert.equal(jobs[2].options.brightness, 25);
});

test('current page redraws on successive sharpness adjustments, keeps old output and discards late callbacks', async () => {
  const { view, jobs, change, fire, released } = slot();
  change({ sharpness: 5 });
  fire(110);
  jobs[0].resolve(art('first'));
  await tick();
  assert.equal(view.enhanced, 'first');
  change({ sharpness: 10 });
  fire(110);
  change({ sharpness: 20 });
  change({ sharpness: 30 });
  fire(110);
  assert.equal(view.enhanced, 'first');
  assert.deepEqual(jobs.map(job => job.options.sharpness), [5, 10, 30]);
  assert.equal(jobs[1].visible(), false);
  assert.notEqual(view.displayedToken, view.renderToken);
  jobs[2].resolve(art('new'));
  jobs[1].status('obsolete');
  jobs[1].resolve(art('old'));
  await tick();
  assert.equal(view.enhanced, 'new');
  assert.equal(view.displayedToken, view.renderToken);
  assert.equal(view.enhancementStatus, '');
  fire(200);
  assert.deepEqual(released.sort(), ['first', 'old']);
  change({ sharpness: 0 });
  assert.equal(view.enhanced, undefined);
  fire(200);
  assert.ok(released.includes('new'));
});

test('a cached page returning without a new image load restores its enhanced bitmap', async () => {
  const { view, jobs, change, fire } = slot();
  change({ sharpness: 15 });
  fire(110);
  jobs[0].resolve(art('before'));
  await tick();
  view.aboutToDisappear();
  assert.equal(view.enhanced, undefined);
  view.aboutToAppear();
  fire(110);
  assert.equal(jobs[1].options.sharpness, 15);
  jobs[1].resolve(art('after'));
  await tick();
  assert.equal(view.enhanced, 'after');
});

test('crop finishing mid-zoom preserves the zoom and a second tap still unlocks swiping', async () => {
  const { view, jobs, change, fire } = slot();
  change({ crop: true, superResolution: true });
  fire(110);
  const event = { fingerList: [{ localX: 150, localY: 300 }] };
  view.handleTap(event, true);
  assert.equal(view.zoomedPage, '2:1');
  jobs[0].resolve(art('cropped', 700, 1150));
  await tick();
  assert.deepEqual([view.zoom.scale, view.zoom.x, view.zoom.y], [2, 50, 0]);
  assert.equal(view.zoomedPage, '2:1');
  view.handleTap(event, true);
  assert.equal(view.zoomedPage, '');
  assert.equal(view.zoom.scale, 1);
});

test('turning crop off restores an inactive strip row whose bitmap has already been released', async () => {
  const { view, jobs, change, fire } = slot();
  change({ continuous: true, crop: true });
  fire(110);
  const crop = { left: 0.05, top: 0, width: 0.75, height: 1 };
  jobs[0].resolve({ ...art('narrow', 600, 1200), crop });
  await tick();
  assert.equal(view.artCrop, crop);
  view.selected = false;
  view.onSelectionChanged();
  assert.equal(view.enhanced, undefined);
  assert.equal(view.artCrop, undefined);
  assert.equal(view.shape, 0.5);
  change({ crop: false });
  assert.equal(view.shape, 800 / 1200);
});

test('unsupported displays skip HDR without changing saved preferences or blocking SDR filters', async () => {
  const { view, jobs, change, fire } = slot({ screenHdr: false });
  change({ hdr: true });
  fire(110);
  assert.equal(jobs.length, 0);
  assert.match(view.enhancementStatus, /屏幕.*HDR/);
  change({ contrast: 20, sharpness: 5 });
  fire(110);
  assert.equal(jobs[0].options.hdr, false);
  assert.equal(view.layout.hdr, true);
  jobs[0].resolve(art('contrast'));
  await tick();
  assert.equal(view.enhanced, 'contrast');
  assert.equal(view.enhancedHdr, false);
  assert.match(view.enhancementStatus, /屏幕.*HDR/);
  fire(3000);
  assert.equal(view.enhancementStatus, '');
});

test('small images fill the viewport and large fixed zoom can shrink without trapping swipes', () => {
  const { view } = slot();
  const zoom = view.zoom;
  zoom.configure('0', '4', 150);
  zoom.setImage(80, 120);
  assert.equal(zoom.scale, 1);
  zoom.doubleTap(200, 300);
  assert.equal(zoom.scale, 2);
  assert.equal(zoom.isZoomed(), true);
  zoom.doubleTap(200, 300);
  assert.equal(zoom.scale, 1);
  zoom.configure('4', '4', 200);
  zoom.beginPinch(200, 300);
  zoom.pinch(0.75, 200, 300);
  assert.equal(zoom.scale, 1.5);
  assert.equal(zoom.isZoomed(), true);
  zoom.pinch(0.1, 200, 300);
  assert.equal(zoom.scale, 1);
  assert.equal(zoom.isZoomed(), false);
});
