import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = ['MangaRegions', 'MangaOcr'].map(name =>
  readFileSync(new URL('../entry/src/main/ets/reader/translation/' + name + '.ets', import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '').replace(/^export /gm, '')).join('\n');
const run = new vm.Script(stripTypeScriptTypes(source +
  '\n;({ fineRegions, mangaRegions, recognizeFinePage, recognizeFineAnchors, recognizeMangaPage })'));
const { fineRegions, mangaRegions } = run.runInNewContext();
const uri = 'file:///downloads/hidden-title/one.jpg';
const tick = () => new Promise(resolve => setImmediate(resolve));

function line(value, x, y, w, h) {
  return { value, cornerPoints: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }], words: [] };
}
const result = (...groups) => ({ blocks: groups.map(lines => ({ lines })) });
const regions = (...groups) => structuredClone(fineRegions(result(...groups), 1000, 2000));

test('fine OCR retains entire Han-only passages, giant titles, tiny marks and numbers without changing reader filters', () => {
  const text = '漢字  原文\n'.repeat(700) + '完';
  const lines = [line(text, 50, 20, 900, 1000), line('123', 10, 1200, 2, 2),
    line('？！', 550, 1550, 32, 25), line(' ', 200, 1600, 25, 25)];
  const rows = regions(lines);
  assert.deepEqual(rows, [
    { text, x: 0.05, y: 0.01, width: 0.9, height: 0.5 },
    { text: '123', x: 0.01, y: 0.6, width: 0.002, height: 0.001 },
    { text: '？！', x: 0.55, y: 0.775, width: 0.032, height: 0.0125 }
  ]);
  assert.equal(mangaRegions(result(lines).blocks, 1000, 2000).length, 0);
  const many = Array.from({ length: 280 }, (_, i) => [line(String(i), 600, i * 6, 5, 3)]);
  assert.equal(regions(...many).length, many.length);
});

test('groups neighboring English and Korean rows without merging similar rows in different OCR blocks', () => {
  const rows = regions([line('하세요', 710, 139, 120, 30), line('안녕', 700, 100, 120, 30)],
    [line('world!', 110, 140, 110, 30), line('Hello', 100, 100, 130, 30)],
    [line('next', 100, 179, 130, 30)]);
  assert.deepEqual(rows.map(r => r.text), ['Hello world!', '안녕 하세요', 'next']);
  assert.deepEqual(rows[0], { text: 'Hello world!', x: 0.1, y: 0.05, width: 0.13, height: 0.035 });
});

test('Japanese columns and fragmented glyphs read top-to-bottom and right-to-left, with conservative cross-block joins', () => {
  const rows = regions(
    [line('ですか？', 750, 120, 40, 190)], [line('元気', 800, 100, 40, 140)],
    [line('次の台詞', 350, 80, 40, 190)], [line('待', 710, 550, 30, 30)], [line('て', 710, 587, 30, 30)],
    [line('違う？', 800, 980, 40, 145)], [line('うん', 750, 990, 40, 160)]);
  assert.deepEqual(rows.map(r => r.text), ['元気ですか？', '次の台詞', '待て', '違う？', 'うん']);
  assert.deepEqual(rows[0], { text: '元気ですか？', x: 0.75, y: 0.05, width: 0.09, height: 0.105 });
  assert.deepEqual(rows[2], { text: '待て', x: 0.71, y: 0.275, width: 0.03, height: 0.0335 });
});

test('deduplication needs both nearly identical bounds and identical text, preserving ruby and repeated dialogue', () => {
  const rows = regions([line('本当', 100, 90, 200, 80)], [line('本当', 102, 91, 200, 80)],
    [line('ほんとう', 120, 95, 100, 24)], [line('本当', 100, 650, 200, 80)]);
  assert.equal(rows.filter(row => row.text === '本当').length, 2);
  assert.equal(rows.filter(row => row.text === 'ほんとう').length, 1);
});

test('a one-glyph final line stays attached to its horizontal or vertical balloon', () => {
  const rows = regions([line('ね', 740, 145, 40, 40), line('そうだ', 792, 100, 40, 145)],
    [line('よ', 160, 603, 25, 25), line('違うんだ', 115, 568, 135, 26)]);
  assert.deepEqual(rows.map(row => row.text), ['そうだね', '違うんだよ']);
});

test('word geometry recovers missing line bounds, while nonempty text with no usable location is an error', () => {
  const words = [line('Hi', 100, 50, 25, 18), line('there', 129, 52, 55, 18)];
  const box = { value: 'Hi there', cornerPoints: [], words };
  const expected = [{ text: 'Hi there', x: 0.1, y: 0.025, width: 0.084, height: 0.01 }];
  assert.deepEqual(regions([box]), expected);
  assert.deepEqual(regions([{ ...box, value: '' }]), expected);
  assert.throws(() => regions([{ ...box, words: [] }]));
  assert.throws(() => regions([line('text', NaN, 20, 30, 40)]));
  assert.throws(() => fineRegions({ value: 'text', blocks: [] }, 1000, 2000));
  assert.throws(() => fineRegions({ blocks: [{ value: 'text', lines: [] }] }, 1000, 2000));
  assert.deepEqual(regions(), []);
  assert.deepEqual(regions([line('  ', 50, 50, 20, 30)]), []);
});

function fixture() {
  const state = { log: [], waits: [], result: result([line('繫', 100, 80, 60, 40)]) };
  const fail = stage => {
    state.log.push(stage);
    if (state.fail === stage || (state.badCleanup && ['release', 'bitmap', 'source', 'close'].includes(stage))) {
      throw new Error(uri + ' private SDK text');
    }
  };
  const image = {
    PixelMapFormat: { RGBA_8888: 3 },
    createImageSource() {
      return {
        async getFrameCount() { return 1; },
        async getImageInfo() { return { size: state.original ?? { width: 4000, height: 8000 } }; },
        async createPixelMap(options) {
          fail('decode');
          state.size = options.desiredSize;
          return {
            async getImageInfo() { return { size: state.decoded ?? { width: 1000, height: 2000 }, pixelFormat: 3 }; },
            async release() { fail('bitmap'); }
          };
        },
        async release() { fail('source'); }
      };
    }
  };
  const fileIo = {
    OpenMode: { READ_ONLY: 0, NONBLOCK: 2, NOFOLLOW: 4 },
    async open(path, mode) { fail('open'); state.path = path; state.mode = mode; return { fd: 23 }; },
    async close() { fail('close'); }
  };
  const textRecognition = {
    async init() { fail('init'); return true; },
    async recognizeText(input, config) {
      fail('ocr');
      state.direction = config.isDirectionDetectionSupported;
      return state.result;
    },
    async release() { fail('release'); if (state.hold) await state.hold; }
  };
  const api = run.runInNewContext({
    fileIo, image, textRecognition, canIUse: () => true,
    setTimeout: (resume, delay) => { state.waits.push(delay); if (state.auto) resume(); else state.resume = resume; }
  });
  return { ...api, state };
}

test('reader alignment preserves authorized document URIs and rejects nonlocal or traversing paths before I/O', async () => {
  const { recognizeFineAnchors, state } = fixture();
  for (const path of ['file://remote/x', 'https://example.org', '/downloads/test', 'file:///cache/../bad',
    'file://docs/./x', 'file://docs/cache/%2e./bad', 'file:///cache/%252E%252e/bad', 'file://docs/a%2f../bad',
    'file:///a%5C..%5cbad', 'file://docs/x%00', 'file:///x\0']) {
    await assert.rejects(recognizeFineAnchors(path), /缓存到本机/);
  }
  assert.deepEqual(state.log, []);
  const doc = 'file://docs/storage/Download/%E6%BC%AB%20%E7%94%BB/one.jpg';
  await recognizeFineAnchors(doc);
  assert.equal(state.path, doc);
  assert.equal(state.mode, 0);
  assert.equal(state.direction, true);
  assert.ok(state.size.width * state.size.height <= 5000000);
  state.original = {width: 6000, height: 6000};
  await recognizeFineAnchors(uri);
  assert.equal(state.mode, 6);
  assert.equal(state.path, '/downloads/hidden-title/one.jpg');
  assert.ok(state.size.width * state.size.height <= 5000000);
  state.decoded = {width: 3500, height: 3500};
  await assert.rejects(recognizeFineAnchors(uri), /解码/);
  assert.equal(state.log.filter(item => item === 'init').length, 2);
  assert.deepEqual(state.log.slice(-3), ['bitmap', 'source', 'close']);
});

test('reader alignment keeps the source direction of square merged groups and normalizes against the actual bitmap', async () => {
  const { recognizeFineAnchors, state } = fixture();
  state.result = result(
    [line('読み', 800, 100, 40, 90)], [line('方は', 750, 100, 40, 90)], [line('縦だ', 700, 100, 40, 90)],
    [line('第一', 100, 300, 60, 32), line('第二', 100, 340, 60, 32), line('第三', 100, 380, 60, 32)],
    [line('待', 700, 550, 30, 30)], [line('て', 700, 587, 30, 30)], [line('ね', 700, 700, 30, 30)]);
  assert.deepEqual(structuredClone(await recognizeFineAnchors(uri)), [
    {text:'読み方は縦だ', x:.7, y:.05, width:.14, height:.045, vertical:true},
    {text:'第一第二第三', x:.1, y:.15, width:.06, height:.056, vertical:false},
    {text:'待て', x:.7, y:.275, width:.03, height:.0335, vertical:true},
    {text:'ね', x:.7, y:.35, width:.03, height:.015}
  ]);
});

test('reader alignment ignores missing and corrupted lines while strict source extraction still rejects them', async () => {
  const { recognizeFineAnchors, recognizeFinePage, state } = fixture();
  const good = line('続き', 700, 100, 40, 140);
  state.result = result([line('欠落', NaN, 50, 10, 30), good, line('\ufffd', 650, 100, 40, 140)],
    [{value:'bad', cornerPoints:[], words:[]}], [null],
    [{value:'原文', cornerPoints:[], words:[line('原文', 250, 300, 110, 30)]}]);
  state.result.blocks.push({value:'unlocated', lines:[]});
  assert.deepEqual(structuredClone(await recognizeFineAnchors(uri)).map(r => r.text), ['続き','原文']);
  await assert.rejects(recognizeFinePage(uri), /不完整/);
  state.result = {value:'bad',blocks:[{value:'broken'}]};
  assert.equal((await recognizeFineAnchors(uri)).length, 0);
});

test('background anchors never queue behind OCR and a local request can follow even a failed alignment', async () => {
  const { recognizeFineAnchors, recognizeMangaPage, state } = fixture();
  state.result = result([line('ok', 200, 100, 80, 40)]);
  let release;
  state.hold = new Promise(resolve => { release = resolve; });
  state.fail = 'ocr';
  const anchors = recognizeFineAnchors(uri);
  await tick();
  assert.equal(state.log.at(-1), 'release');
  const local = recognizeMangaPage(uri);
  await assert.rejects(recognizeFineAnchors(uri), /稍后再试/);
  state.fail = '';
  assert.equal(state.log.filter(item => item === 'open').length, 1);
  release();
  await assert.rejects(anchors, e => !/private|hidden-title|jpg|SDK/.test(e.message));
  assert.deepEqual(structuredClone(await local), [{ x:.2, y:.05, width:.08, height:.02, text:'ok' }]);
  const other = recognizeMangaPage(uri);
  await assert.rejects(recognizeFineAnchors(uri), /稍后再试/);
  await other;
  assert.deepEqual(state.waits, []);
  assert.equal(state.log.filter(item => item === 'open').length, 3);
});

test('fine pages use local downloads and direction detection, normalize by actual bitmap and distinguish blank pages', async () => {
  const { recognizeFinePage, state } = fixture();
  for (const path of ['file://docs/path', 'https://example.org', '/downloads/test', 'file:///cache/../bad', 'file:///x\0']) {
    await assert.rejects(recognizeFinePage(path));
  }
  assert.deepEqual(state.log, []);
  assert.deepEqual(structuredClone(await recognizeFinePage(uri)), [
    { text: '繫', x: 0.1, y: 0.04, width: 0.06, height: 0.02 }
  ]);
  assert.equal(state.path, '/downloads/hidden-title/one.jpg');
  assert.equal(state.mode, 6);
  assert.equal(state.direction, true);
  assert.equal(state.size.height, 4096);
  state.result = { value: '', blocks: [] };
  assert.equal((await recognizeFinePage(uri)).length, 0);
  state.result = { value: 'private SDK text', blocks: [] };
  await assert.rejects(recognizeFinePage(uri), e => /不完整/.test(e.message) && !e.message.includes('private'));
});

test('a fine request waits for the reader to finish releasing, while offline requests still fail fast', async () => {
  const { recognizeFinePage, recognizeMangaPage, state } = fixture();
  let release;
  state.hold = new Promise(resolve => { release = resolve; });
  const reading = recognizeMangaPage(uri);
  await tick();
  assert.equal(state.log.at(-1), 'release');
  const fine = recognizeFinePage(uri);
  assert.deepEqual(state.waits, [100]);
  await assert.rejects(recognizeMangaPage(uri), /稍后再试/);
  release();
  await reading;
  state.resume();
  await fine;
  const cycle = ['open', 'decode', 'init', 'ocr', 'release', 'bitmap', 'source', 'close'];
  assert.deepEqual(state.log, [...cycle, ...cycle]);
});

test('busy timeout leaves the engine owner untouched and a later page can still succeed', async () => {
  const { recognizeFinePage, state } = fixture();
  let release;
  state.hold = new Promise(resolve => { release = resolve; });
  state.auto = true;
  const first = recognizeFinePage(uri);
  await tick();
  await assert.rejects(recognizeFinePage(uri), /稍后再试/);
  assert.equal(state.waits.reduce((a, b) => a + b, 0), 5000);
  assert.equal(state.log.filter(x => x === 'open').length, 1);
  release();
  await first;
  assert.equal((await recognizeFinePage(uri)).length, 1);
});

test('recognition exceptions cannot become blank pages or leak filenames, even if releases throw', async () => {
  for (const stage of ['open', 'decode', 'init', 'ocr']) {
    const { recognizeFinePage, state } = fixture();
    state.fail = stage;
    state.badCleanup = true;
    await assert.rejects(recognizeFinePage(uri), e => !/private|hidden-title|jpg|SDK/.test(e.message));
    if (stage === 'ocr') assert.deepEqual(state.log.slice(-4), ['release', 'bitmap', 'source', 'close']);
    state.fail = '';
    state.badCleanup = false;
    assert.equal((await recognizeFinePage(uri)).length, 1);
  }
});
