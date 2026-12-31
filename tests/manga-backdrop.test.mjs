import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../entry/src/main/ets/reader/translation/' + name + '.ets', import.meta.url),
  'utf8').replace(/^import .*;$/gm, '').replace(/^export /gm, '').replace(/^@Concurrent$/gm, '');
const script = new vm.Script(stripTypeScriptTypes(source('MangaBackdrop') + '\n;loadMangaBackdrop'));
const uri = 'file:///cache/comic/01.jpg';
const doc = 'file://docs/storage/Downloads/%E6%BC%AB%20%E7%94%BB/02.jpg';
const regions = [
  { x: .67, y: .2, width: .12, height: .29, text: 'first', vertical: true },
  { x: 0, y: .7, width: .4, height: .3, text: 'second' }
];

function fixture(worker) {
  const state = {
    log: [], opens: [], original: { width: 960, height: 1440 },
    actual: { width: 20, height: 16 }, format: 'rgba', frames: 1, visible: true
  };
  function note(stage) {
    state.log.push(stage);
    if (stage === state.expire) state.visible = false;
    if (stage === state.fail || (state.failReleases && stage.startsWith('release'))) {
      throw new Error('private path or SDK message');
    }
  }
  const fileIo = {
    OpenMode: { READ_ONLY: 1, NOFOLLOW: 2, NONBLOCK: 4 },
    async open(path, mode) { note('open'); state.opens.push([path, mode]); return { fd: 34 }; },
    async close() { note('close'); }
  };
  const image = {
    PixelMapFormat: { RGBA_8888: 'rgba' }, AlphaType: { PREMUL: 'premul' }, AllocatorType: { SHARE_MEMORY: 'shared' },
    createImageSource() {
      note('source');
      return {
        async getFrameCount() { note('frames'); return state.frames; },
        async getImageInfo() { note('original'); return { size: state.original }; },
        async createPixelMap(options) {
          note('decode');
          state.decode = structuredClone(options);
          return {
            async getImageInfo() { note('actual'); return { size: state.actual, pixelFormat: state.format }; },
            async readPixelsToBuffer(bytes) {
              note('read');
              if (state.pixels) new Uint8Array(bytes).set(state.pixels);
              else new Uint8Array(bytes).fill(51);
            },
            async release() { note('release pixels'); }
          };
        },
        async release() { note('release source'); }
      };
    },
    async createPixelMapUsingAllocator(bytes, options, allocator) {
      note('patch');
      state.patch = { bytes, options: structuredClone(options), allocator };
      return { async release() { note('release patch'); } };
    }
  };
  function restoreMangaPixels(bytes, w, h, boxes, tone) {
    note('worker');
    state.args = [bytes.byteLength, new Uint8Array(bytes)[0], w, h, [...boxes], [...tone]];
    if (state.malformed !== undefined) return state.malformed;
    const result = new ArrayBuffer(8 + (state.headerOnly ? 0 : 4 * w * h));
    new Uint32Array(result, 0, 2).set([0x80000001, 3]);
    if (!state.headerOnly) new Uint8Array(result, 8).set([72, 36, 12, 128]);
    return result;
  }
  const taskpool = {
    Task: class { constructor(fn, ...args) { this.run = () => fn(...args); } },
    async execute(task) {
      note('execute');
      if (state.hold) await state.hold;
      return task.run();
    }
  };
  const load = script.runInNewContext({ ArrayBuffer, fileIo, image, restoreMangaPixels: worker ?? restoreMangaPixels, taskpool });
  return { state, run: (path = uri, rows = regions, visible = () => state.visible, tone) =>
    load(path, rows, visible, tone) };
}

test('the actual repair worker leaves unmarked pixels transparent and applies tone only to the repaired stroke', async () => {
  const worker = vm.runInNewContext(stripTypeScriptTypes(['MangaInk', 'MangaInpaint'].map(source).join('\n') +
    '\n;restoreMangaPixels'), { ArrayBuffer });
  const { state, run } = fixture(worker);
  state.actual = { width: 80, height: 64 };
  state.pixels = new Uint8Array(80 * 64 * 4);
  const pos = (x, y) => (y * 80 + x) * 4;
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 80; x++) {
      const ink = x >= 36 && x < 42 && y >= 23 && y < 39;
      state.pixels.set(ink ? [8, 8, 8, 255] : [220, 202, 180, 255], pos(x, y));
    }
  }
  const box = { x: .25, y: .25, width: .5, height: .5, text: 'test' };
  const result = await run(uri, [box], () => true, [10, 0, 0]);
  assert.equal(result.styles.length, 1);
  assert.ok(result.styles[0] & 4);
  assert.equal(result.styles[0] & 16, 0, 'local repairs do not claim fine translation anchors');
  const patch = state.patch.bytes;
  assert.deepEqual([...new Uint8Array(patch, pos(40, 31), 4)], [235, 217, 195, 255]);
  assert.deepEqual([...new Uint8Array(patch, pos(22, 18), 4)], [0, 0, 0, 0]);
  assert.deepEqual([...new Uint8Array(patch, pos(62, 52), 4)], [0, 0, 0, 0]);
  await result.bitmap.release();
});

test('the worker gets actual RGBA dimensions, ordered geometry and reader tone after page resources are released', async () => {
  const { state, run } = fixture();
  const tone = [11, -25, 60];
  const result = await run(uri, regions, () => true, tone);
  assert.deepEqual(state.opens, [['/cache/comic/01.jpg', 7]]);
  assert.deepEqual(state.decode, { desiredSize: state.original, desiredPixelFormat: 'rgba' });
  assert.deepEqual(state.args, [1280, 51, 20, 16, [.67, .2, .12, .29, 0, .7, .4, .3], tone]);
  assert.deepEqual(state.log.slice(-6), ['release pixels', 'release source', 'close', 'execute', 'worker', 'patch']);
  assert.deepEqual([...result.styles], [0x80000001, 3]);
  assert.equal(result.width, state.actual.width);
  assert.equal(result.height, state.actual.height);
  assert.equal(state.patch.allocator, 'shared');
  assert.deepEqual(state.patch.options, {
    size: state.actual, srcPixelFormat: 'rgba', pixelFormat: 'rgba', alphaType: 'premul'
  });
  assert.equal(state.patch.bytes.byteLength, 1280);
  assert.deepEqual([...new Uint8Array(state.patch.bytes, 0, 8)], [72, 36, 12, 128, 0, 0, 0, 0]);
  await result.bitmap.release();
  assert.equal(state.log.at(-1), 'release patch');
});

test('document grants stay intact, decode respects both budgets and style-only output skips PixelMap creation', async () => {
  for (const [width, height] of [[4096, 12000], [6000, 6000], [10240, 512]]) {
    const { state, run } = fixture();
    state.headerOnly = true;
    state.original = { width, height };
    assert.deepEqual(structuredClone(await run(doc)), { styles: [0x80000001, 3], ...state.actual });
    assert.deepEqual(state.opens, [[doc, 1]]);
    const size = state.decode.desiredSize;
    assert.ok(Math.max(size.width, size.height) <= 3072 && size.width * size.height <= 3500000);
    assert.ok(Math.max(size.width, size.height) === 3072 || size.width * size.height > 3490000);
    assert.deepEqual(state.args.at(-1), []);
    assert.equal(state.log.includes('patch'), false);
  }
});

test('remote, traversing and invalid URI or region inputs never reach the file system', async () => {
  const { state, run } = fixture();
  for (const path of ['/cache/01.jpg', 'file://remote/01.jpg', 'https://example.org/01.jpg', 'file:////a',
    'file:///cache/../01.jpg', 'file://docs/cache/%2e./img', 'file:///cache/%252e%252E/img',
    'file://docs/cache%2f../img', 'file://docs/a%5c../b', 'file:///im\0age', 'file://docs/x%00']) {
    assert.equal(await run(path), undefined);
  }
  for (const invalid of [{ x: -.01 }, { y: 1 }, { width: NaN }, { height: 0 }, { x: .99 }, { height: Infinity }]) {
    assert.equal(await run(uri, [regions[1], { ...regions[0], ...invalid }]), undefined);
  }
  assert.equal(await run(uri, []), undefined);
  assert.equal(await run(uri, Array(257).fill(regions[0])), undefined);
  assert.deepEqual(state.log, []);
});

test('animated, malformed and unexpectedly oversized decodes never allocate a worker input', async () => {
  for (const invalid of [{ frames: 2 }, { frames: 0 }, { original: { width: NaN, height: 24 } },
    { original: { width: 300, height: 0 } }, { actual: { width: 3073, height: 500 } },
    { actual: { width: 2000, height: 2000 } }, { actual: { width: -4, height: 12 } }, { format: 'bgra' }]) {
    const { state, run } = fixture();
    Object.assign(state, invalid);
    assert.equal(await run(), undefined);
    assert.equal(state.log.includes('read'), false);
    assert.equal(state.log.includes('execute'), false);
    assert.deepEqual(state.log.slice(-2), ['release source', 'close']);
    assert.equal(state.log.includes('release pixels'), state.log.includes('decode'));
  }
});

test('broken worker headers or patches never become an image or a partial list of styles', async () => {
  const { state, run } = fixture();
  for (const broken of [null, new Uint32Array(2), new ArrayBuffer(4), new ArrayBuffer(12), new ArrayBuffer(1292)]) {
    state.malformed = broken;
    assert.equal(await run(), undefined);
  }
  assert.equal(state.log.includes('patch'), false);
});

test('failed stages release each acquired resource, suppress SDK errors and leave the next page usable', async () => {
  for (const stage of ['open', 'source', 'frames', 'original', 'decode', 'actual', 'read', 'execute', 'worker', 'patch']) {
    const { state, run } = fixture();
    state.fail = stage;
    state.failReleases = true;
    assert.equal(await run(), undefined);
    for (const [start, end] of [['open', 'close'], ['source', 'release source'], ['decode', 'release pixels']]) {
      assert.equal(state.log.filter(it => it === end).length, Number(state.log.includes(start) && stage !== start));
    }
    state.fail = '';
    state.headerOnly = true;
    assert.deepEqual(structuredClone(await run()), { styles: [0x80000001, 3], ...state.actual });
  }
});

test('a stale page stops at the next boundary and releases a late patch even if visibility throws', async () => {
  for (const stage of ['open', 'frames', 'original', 'decode', 'actual', 'read', 'worker', 'patch']) {
    const { state, run } = fixture();
    state.expire = stage;
    assert.equal(await run(), undefined);
    assert.equal(state.log.includes('release pixels'), state.log.includes('decode'));
    assert.equal(state.log.includes('release patch'), stage === 'patch');
    assert.equal(state.log.includes('close'), true);
    const work = state.log.filter(s => !s.startsWith('release') && s !== 'close');
    assert.equal(work.at(-1), stage);
  }
  const { state, run } = fixture();
  assert.equal(await run(uri, regions, () => {
    if (state.patch) throw new Error('reader destroyed');
    return true;
  }), undefined);
  assert.equal(state.log.at(-1), 'release patch');
});

test('two readers share one queue and swiped-away jobs never open a file or publish a stale patch', async () => {
  const { state, run } = fixture();
  let resume;
  state.hold = new Promise(resolve => { resume = resolve; });
  const first = run();
  const stale = run('file:///old.jpg');
  const current = run(doc, regions, () => true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.log.at(-1), 'execute');
  assert.equal(state.opens.length, 1);
  state.visible = false;
  resume();
  assert.equal(await first, undefined);
  assert.equal(await stale, undefined);
  const result = await current;
  assert.deepEqual(state.opens, [['/cache/comic/01.jpg', 7], [doc, 1]]);
  assert.equal(state.log.filter(s => s === 'patch').length, 1);
  await result.bitmap.release();
});

const fineWorker = vm.runInNewContext(stripTypeScriptTypes(['MangaInk', 'FineBalloons', 'FinePlacement', 'FineEffects', 'MangaInpaint']
  .map(source).join('\n') + '\n;restoreMangaPixels'), { ArrayBuffer, Math });

// A small pink balloon and another block at the same height with nearly
// identical background brightness. Use separated strokes, not OCR hints.
function balloons() {
  const { state, run } = fixture(fineWorker);
  const width = 500, height = 680;
  state.actual = {width,height};
  state.pixels = new Uint8Array(width * height * 4);
  const at = (x,y) => 4*(y*width+x);
  for (let i=0; i<state.pixels.length; i+=4) state.pixels.set([182,182,182,255],i);
  for (const [cx,cy,rx,ry,cols,lines,paper] of [
    [75,65,24,42,1,3,[241,166,155,255]],
    [190,285,47,66,4,6,[246,246,246,255]],
  ]) {
    for(let y=cy-ry; y<=cy+ry; y++) for(let x=cx-rx; x<=cx+rx; x++){
      const dist = Math.hypot((x-cx)/rx,(y-cy)/ry);
      if (dist < 1) state.pixels.set(dist < .95 ? paper : [20,20,20,255],at(x,y));
    }
    for(let col=0; col<cols; col++) for(let row=0; row<lines; row++) {
      const ox = cx + (col-(cols-1)/2)*16;
      const oy = cy + (row-(lines-1)/2)*14;
      for (let y=oy-5;y<=oy+5;y++) for(let x=ox-5;x<=ox+5;x++) {
        if (x===ox-4 || x===ox+4 || y===oy || y===oy+3) state.pixels.set([8,8,8,255], at(x,y));
      }
    }
  }
  return { state,run,at };
}

test('fine worker corrects distant boxes before erasure and sends the same coordinates to the canvas', async () => {
  const { state,run,at } = balloons();
  const rows = [
    { x:.17, y:.092, width:.06, height:.085, text:'咦？', anchored:false },
    { x:.53, y:.34, width:.14, height:.18, text:'接下来是新闻，最近的米价……', anchored:false },
  ];
  const copy = structuredClone(rows);
  const result = await run(uri,rows);
  assert.deepEqual(rows,copy);
  assert.deepEqual([...result.styles],[16 | 6,16 | 6]);
  const positions = result.positions;
  assert.equal(positions.length,8);
  for (const [i,x,y,bg] of [[0,75,65,[241,166,155,255]], [4,190,285,[246,246,246,255]]]) {
    assert.ok(Math.abs((positions[i]+positions[i+2]/2)*500-x)<2);
    assert.ok(Math.abs((positions[i+1]+positions[i+3]/2)*680-y)<2);
    const sample = i === 0 ? at(x,y) : at(x-8,y-7);
    assert.deepEqual([...new Uint8Array(state.patch.bytes,sample,4)],bg);
  }
  for (const pos of [at(51,65),at(293,285),at(100,93)]) assert.equal(new Uint8Array(state.patch.bytes)[pos+3],0);
});

test('only the copy matched to the balloon carries the placement flag, in either response order', async () => {
  const inside = { x:.31, y:.355, width:.14, height:.13, text:'请吧，喝完就回去工作吧。我还有事，走不了。', anchored:false };
  const below = { x:.27, y:.46, width:.14, height:.13, text:'请喝吧，喝完就回去忙你的工作。我也还有事，去不了。', anchored:false };
  for (const rows of [[inside,below],[below,inside]]) {
    const { state, run, at } = balloons();
    const result = await run(uri, rows);
    assert.deepEqual([...result.styles], rows.map(row => row === inside ? 16 | 6 : 0));
    const hit = 4 * rows.indexOf(inside);
    const miss = 4 * rows.indexOf(below);
    const pos = result.positions;
    assert.ok(Math.abs((pos[hit] + pos[hit+2]/2) * 500 - 190) < 2);
    assert.ok(Math.abs((pos[hit+1] + pos[hit+3]/2) * 680 - 285) < 2);
    assert.ok(Math.abs(pos[miss] - below.x) < 1e-6 && Math.abs(pos[miss+1] - below.y) < 1e-6);
    assert.equal(new Uint8Array(state.patch.bytes)[at(170,357)+3], 0);
    await result.bitmap.release();
  }
});

test('confirmed OCR positions survive a style-only response when no ink can be repaired', async () => {
  const { state, run } = balloons();
  const result = await run(uri, [{x:.78, y:.8, width:.12, height:.1, text:'已有本地定位', anchored:true}]);
  assert.deepEqual([...result.styles],[16]);
  assert.equal(state.patch, undefined);
  assert.equal(result.bitmap, undefined);
});

test('ambiguous, distant or missing bubbles leave the page intact', async () => {
  const {state,run} = balloons();
  const row = {x:.17,y:.092,width:.06,height:.085,text:'咦？',anchored:false};
  const result = await run(uri,[row,{...row,x:.171},{...row,x:.79,y:.8}]);
  assert.deepEqual([...result.styles],[0,0,0]);
  assert.equal(state.patch,undefined);
  assert.equal(result.bitmap,undefined);
  assert.ok(Math.abs(result.positions[0] - row.x) < 1e-6);
});
