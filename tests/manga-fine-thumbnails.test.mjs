import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const code = readFileSync(new URL('../entry/src/main/ets/reader/translation/FineThumbnails.ets',
  import.meta.url), 'utf8').replace(/^import .+;$/gm, '').replace(/^export /gm, '');
const script = new vm.Script(stripTypeScriptTypes(code + '\n;({ fineThumbnail, finePageWeight })'));
const jpeg = Buffer.from('ffd8ffe0000afefefeffd9', 'hex');

function setup(t, width, height, fault = '', actualSize) {
  const held = [];
  const calls = [];
  let desiredSize;
  let packed;
  const step = name => {
    calls.push(name);
    if (fault === name) throw new Error('private path or native exception');
  };
  const take = name => {
    step(name);
    held.push(name);
    return async () => {
      assert.equal(held.pop(), name);
      step('release ' + name);
    };
  };
  const fileIo = {
    OpenMode: { READ_ONLY: 2, NOFOLLOW: 8 },
    async open(path, flags) {
      assert.equal(path, '/private/page.png');
      assert.equal(flags, 10);
      return { fd: 17, release: take('file') };
    },
    async close(file) { await file.release(); }
  };
  const image = {
    createImageSource(fd) {
      assert.equal(fd, 17);
      return {
        release: take('source'),
        async getImageInfo() { step('original info'); return { size: { width, height } }; },
        async createPixelMap(options) {
          desiredSize = { ...options.desiredSize };
          return {
            release: take('pixel'),
            async getImageInfo() { step('preview info'); return { size: actualSize || desiredSize }; }
          };
        }
      };
    },
    createImagePacker() {
      return {
        release: take('packer'),
        async packToData(pixel, options) {
          step('pack');
          assert.equal(typeof pixel.getImageInfo, 'function');
          assert.equal(options.format, 'image/jpeg');
          assert.equal(options.quality, 80);
          packed = fault === 'empty' ? new Uint8Array(0) : Uint8Array.from(jpeg);
          return packed.buffer;
        }
      };
    }
  };
  const util = { Base64Helper: class {
    async encodeToString(bytes) {
      step('encode');
      return Buffer.from(bytes).toString('base64');
    }
  } };
  t.after(() => {
    assert.deepEqual(held, [], 'all acquired resources released in reverse order');
    if (packed) assert.ok(packed.every(byte => !byte), 'temporary JPEG wiped');
  });
  const { fineThumbnail, finePageWeight } = script.runInNewContext({ fileIo, image, util });
  return { run: () => fineThumbnail('/private/page.png', 13), weigh: () => finePageWeight('/private/page.png', 13),
    size: () => desiredSize, calls };
}

test('the original-only planner uses image dimensions without decoding or encoding', async t => {
  for (const [width, height] of [[1280, 1920], [197, 303], [48000, 64000], [30000, 1]]) {
    const { weigh, run, calls } = setup(t, width, height);
    const weight = await weigh();
    assert.equal(weight, Math.ceil(width / 32) * Math.ceil(height / 32) + 1024);
    assert.deepEqual(calls, ['file', 'source', 'original info', 'release source', 'release file']);
    assert.equal(weight, (await run()).weight);
  }
});

test('failed dimension probes name the page, mask paths and release resources without decoding', async t => {
  for (const fault of ['file', 'source', 'original info', 'release source', 'release file']) {
    const { weigh, calls } = setup(t, 1600, 2400, fault);
    await assert.rejects(weigh(), error => /第 14 页.*尺寸失败/.test(error.message) && !error.message.includes('private'));
    assert.ok(!calls.includes('pixel'));
  }
});

test('preview decodes straight to a bounded size and never enlarges small originals', async t => {
  for (const [width, height, targetWidth, targetHeight] of [
    [1280, 1920, 640, 960], [1920, 1280, 960, 640], [960, 960, 960, 960],
    [197, 303, 197, 303], [48000, 64000, 720, 960], [30000, 1, 960, 1]
  ]) {
    const { run, size, calls } = setup(t, width, height);
    const result = await run();
    assert.deepEqual(size(), { width: targetWidth, height: targetHeight });
    assert.equal(result.url, 'data:image/jpeg;base64,' + jpeg.toString('base64'));
    assert.equal(result.weight, Math.ceil(width / 32) * Math.ceil(height / 32) + 1024);
    assert.equal(result.previewWeight, Math.ceil(targetWidth / 32) * Math.ceil(targetHeight / 32) + 64);
    assert.equal(calls.filter(call => call === 'pixel').length, 1);
  }
});

test('reference weight uses the dimensions actually decoded while the translation uses original resolution', async t => {
  const { run } = setup(t, 1280, 1920, '', { width: 641, height: 960 });
  const result = await run();
  assert.equal(result.previewWeight, 21 * 30 + 64);
  assert.equal(result.weight, 40 * 60 + 1024);
});

test('invalid original dimensions fail before allocation with a page number', async t => {
  for (const width of [0, -2, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
    const { run, weigh, calls } = setup(t, width, 1280);
    await assert.rejects(weigh(), /第 14 页.*尺寸失败/);
    await assert.rejects(run(), /第 14 页.*参考图失败/);
    assert.ok(!calls.includes('pixel'));
  }
});

test('partial failures mask paths and release the file, image source, pixel map and packer', async t => {
  for (const fault of ['file', 'source', 'original info', 'pixel', 'preview info', 'packer', 'pack',
    'empty', 'encode', 'release packer', 'release pixel', 'release source', 'release file']) {
    const { run } = setup(t, 1600, 2400, fault);
    await assert.rejects(run(), error => /第 14 页.*参考图失败/.test(error.message) && !error.message.includes('private'));
  }
});
