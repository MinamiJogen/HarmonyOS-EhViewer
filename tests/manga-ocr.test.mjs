import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Run the production geometry and OCR lifecycle with synthetic Core Vision results.
const source = ['MangaRegions', 'MangaOcr'].map(name =>
  readFileSync(new URL('../entry/src/main/ets/reader/translation/' + name + '.ets', import.meta.url), 'utf8')
    .replace(/^import .*;$/gm, '').replace(/^export /gm, '')).join('\n');
const script = new vm.Script(stripTypeScriptTypes(source + '\n;({ mangaRegions, recognizeMangaPage })'));
const { mangaRegions } = script.runInNewContext();

function line(value, x, y, w, h) {
  return { value, cornerPoints: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }] };
}

function regions(...blocks) {
  return structuredClone(mangaRegions(blocks.map(lines => ({ lines })), 1000, 2000));
}

test('group nearby rows by font size and horizontal overlap, preserving separate balloons and blocks', () => {
  const result = regions([
    line('world!', 110, 140, 100, 30), line('Hi', 600, 100, 60, 30),
    line('Hello', 100, 100, 120, 30), line('안녕', 110, 500, 120, 30), line('하세요', 100, 540, 140, 30)
  ], [line('Next', 100, 180, 150, 30)]);
  assert.deepEqual(result[0], { x: 0.1, y: 0.05, width: 0.12, height: 0.035, text: 'Hello world!' });
  assert.deepEqual(result.map(r => r.text), ['Hello world!', 'Hi', '안녕 하세요', 'Next']);
});

test('vertical Japanese columns run right to left and retain kanji-only fragments', () => {
  assert.deepEqual(regions([
    line('ですか？', 750, 110, 40, 200), line('元気', 800, 100, 40, 140),
    line('またね', 320, 120, 40, 200)
  ]), [
    { x: 0.75, y: 0.05, width: 0.09, height: 0.105, text: '元気ですか？' },
    { x: 0.32, y: 0.06, width: 0.04, height: 0.1, text: 'またね' }
  ]);
  assert.equal(regions([line('ね', 420, 140, 30, 30), line('よ', 420, 101, 30, 30)])[0].text, 'よね');
});

test('one vertical sentence survives a block split regardless of OCR order', () => {
  const right = line('元気', 800, 100, 40, 140);
  const left = line('ですか？', 750, 110, 40, 200);
  const expected = [{ x: 0.75, y: 0.05, width: 0.09, height: 0.105, text: '元気ですか？' }];
  assert.deepEqual(regions([left], [right]), expected);
  assert.deepEqual(regions([right], [left]), expected);
  // The final short column in a centred balloon starts well below the first.
  assert.equal(regions([line('なんだ', 800, 100, 40, 260)], [line('よ！', 750, 180, 40, 100)])[0].text,
    'なんだよ！');
});

test('cross-block joining respects gaps, separate balloons, font sizes and non-CJK text', () => {
  for (const [right, left] of [
    [line('また', 800, 100, 40, 160), line('ねえ', 720, 110, 40, 150)],
    [line('また', 800, 100, 40, 160), line('ねえ', 750, 210, 40, 150)],
    [line('また', 800, 100, 40, 160), line('ねえ', 775, 110, 18, 150)],
    [line('また？', 800, 100, 40, 160), line('ねえ', 750, 110, 40, 150)],
    [line('OK', 800, 100, 40, 160), line('GO', 750, 110, 40, 150)]
  ]) assert.equal(regions([right], [left]).length, 2);
});

test('a tentative join wider than the mask budget retains the original columns', () => {
  const result = regions([line('おはよう', 720, 200, 120, 900)], [line('ございます', 570, 200, 120, 900)]);
  assert.deepEqual(result.map(r => r.text), ['おはよう', 'ございます']);
  assert.ok(result.every(r => r.width * r.height <= 0.1));
});

test('an overlapping ruby annotation cannot displace the main dialogue when reported first', () => {
  const main = line('本当ですか？', 100, 100, 300, 90);
  const ruby = line('ほんとう', 115, 105, 115, 25);
  const expected = [{ x: 0.1, y: 0.05, width: 0.3, height: 0.045, text: '本当ですか？' }];
  assert.deepEqual(regions([ruby], [main]), expected);
  assert.deepEqual(regions([main], [ruby]), expected);
});

test('keep isolated Japanese questions and kanji dialogue on Japanese pages, skip Chinese-only pages', () => {
  assert.equal(regions([line('大丈夫？', 100, 100, 140, 30)])[0].text, '大丈夫？');
  assert.deepEqual(regions([line('明日', 700, 100, 40, 120)], [line('どうする？', 800, 460, 40, 220)])
    .map(r => r.text), ['明日', 'どうする？']);
  const chinese = [line('男子汉大丈夫！', 50, 50, 300, 40), line('明天见！', 200, 400, 160, 40),
    line('我很好', 150, 900, 150, 40)];
  assert.deepEqual(regions(chinese), []);
  assert.deepEqual(regions(chinese, [line('ドン', 600, 200, 35, 100)]).map(r => r.text), ['ドン']);
});

test('Japanese dialogue follows top-to-bottom rows and reads across each row from the right', () => {
  const first = line('あのね', 800, 160, 40, 160);
  const second = line('なに？', 150, 100, 40, 180);
  const third = line('いいよ', 700, 540, 40, 170);
  assert.deepEqual(regions([third], [second], [first]).map(r => r.text), ['あのね', 'なに？', 'いいよ']);
});

test('clip skewed bounds, discard oversized, duplicate, empty, nonfinite and target-language regions', () => {
  const tilted = line('ハイ', -10, 1900, 110, 150);
  tilted.cornerPoints[1].y = 1880;
  assert.deepEqual(regions([tilted], [tilted], [line('很高兴', 50, 20, 100, 30)],
    [line('……？！123', 400, 20, 100, 50)], [line('   ', 320, 100, 300, 60)],
    [line('TITLE', 0, 0, 950, 900)], [line('Tiny', 0, 0, 2, 4)],
    [line('X', NaN, 120, 200, 50)], [{ value: 'x', cornerPoints: [] }]),
  [{ x: 0, y: 0.94, width: 0.1, height: 0.06, text: 'ハイ' }]);
});

function fixture(options = {}) {
  const log = [];
  const file = { fd: 23 };
  const bitmap = {
    getImageInfo: async () => ({ size: { width: 1000, height: 2000 }, pixelFormat: 3 }),
    release: async () => { log.push('bitmap'); }
  };
  const source = {
    getFrameCount: async () => options.frames ?? 1,
    getImageInfo: async () => ({ size: options.size ?? { width: 4000, height: 8000 } }),
    createPixelMap: async opts => {
      log.push('decode');
      assert.equal(opts.desiredPixelFormat, 3);
      const { width, height } = opts.desiredSize;
      assert.ok(width * height <= 5010000);
      assert.equal(width * 2, height);
      return bitmap;
    },
    release: async () => { log.push('source'); }
  };
  const { recognizeMangaPage } = script.runInNewContext({
    canIUse: cap => cap === 'SystemCapability.AI.OCR.TextRecognition' && !options.unsupported,
    fileIo: {
      OpenMode: { READ_ONLY: 0 },
      open: async (path, mode) => { log.push([path, mode]); return file; },
      close: async f => { log.push(['close', f]); }
    },
    image: {
      PixelMapFormat: { RGBA_8888: 3 },
      createImageSource: fd => { log.push(fd); return source; }
    },
    textRecognition: {
      init: async () => { log.push('init'); return !options.unavailable; },
      recognizeText: async (input, config) => {
        log.push('ocr');
        assert.equal(input.pixelMap, bitmap);
        assert.equal(config.isDirectionDetectionSupported, true);
        if (options.failure) throw new Error('private/secret.jpg: text');
        return { blocks: [{ lines: [line('ok', 100, 80, 100, 40)] }] };
      },
      release: async () => {
        log.push('release');
        if (options.failure) throw new Error('private');
      }
    }
  });
  return { recognizeMangaPage, log };
}

const page = 'file:///cache/one.jpg';
const docs = 'file://docs/storage/Download/%E6%BC%AB%20%E7%94%BB/one.jpg';

test('decode private files and authorized document URIs by fd, normalize by the resulting bitmap', async () => {
  for (const [uri, target] of [[page, '/cache/one.jpg'], [docs, docs]]) {
    const { recognizeMangaPage, log } = fixture();
    assert.deepEqual(structuredClone(await recognizeMangaPage(uri)),
      [{ x: 0.1, y: 0.04, width: 0.1, height: 0.02, text: 'ok' }]);
    assert.deepEqual(log, [[target, 0], 23, 'decode', 'init', 'ocr', 'release', 'bitmap', 'source', ['close', { fd: 23 }]]);
  }
});

test('a second reader cannot open the OCR engine before the first finishes releasing it', async () => {
  const { recognizeMangaPage, log } = fixture();
  const first = recognizeMangaPage(page);
  await assert.rejects(recognizeMangaPage(docs), /稍后再试/);
  await first;
  await recognizeMangaPage(docs);
  assert.deepEqual(log.filter(item => item === 'init' || item === 'release'), ['init', 'release', 'init', 'release']);
});

test('non-local sources and unsupported devices never access a file', async () => {
  const { recognizeMangaPage, log } = fixture({ unsupported: true });
  for (const uri of ['https://a/b.jpg', 'file://host/page.jpg', '/cache/one.jpg', 'file:///a\0b']) {
    await assert.rejects(recognizeMangaPage(uri), /缓存到本机/);
  }
  await assert.rejects(recognizeMangaPage(page), /暂不支持鸿蒙/);
  assert.deepEqual(log, []);
});

test('early returns and SDK errors release acquired resources and do not leak sensitive messages', async () => {
  for (const [options, message, operations] of [
    [{ frames: 2 }, /动图/, []],
    [{ size: { width: 100, height: 200 } }, /尺寸/, []],
    [{ unavailable: true }, /服务暂不可用/, ['decode', 'init', 'bitmap']],
    [{ failure: true }, /文字识别失败/, ['decode', 'init', 'ocr', 'release', 'bitmap']]
  ]) {
    const { recognizeMangaPage, log } = fixture(options);
    await assert.rejects(recognizeMangaPage(page), err => {
      assert.match(err.message, message);
      assert.doesNotMatch(err.message, /private|secret|jpg|cache/);
      return true;
    });
    assert.deepEqual(log.slice(2), [...operations, 'source', ['close', { fd: 23 }]]);
  }
});
