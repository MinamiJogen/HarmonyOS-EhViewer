import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../entry/src/main/ets/reader/translation/' + name + '.ets',
  import.meta.url), 'utf8');
const script = new vm.Script(stripTypeScriptTypes((source('FineFiles') + '\n' + source('FineSource'))
  .replace(/^import .+;$/gm, '').replace(/^export /gm, '') + '\n;({ fineImageGroups, fineImageInputs, fineOriginal, fineUploadPlan, fineNeedsFiles })'));
const { fineImageGroups, fineNeedsFiles } = script.runInNewContext();
const plan = (indices, paths, sizes, weights = indices.map(() => 3220), ...args) => Array.from(fineImageGroups(indices,paths,sizes,weights,...args), batch => Array.from(batch));
const limit = 17 * 1024 * 1024;

test('the original byte budget only chooses inline versus hosted transport, never the number of requests', () => {
  const pages = [2, 3, 5, 8, 12, 15, 17, 18, 23, 29, 34, 40];
  const sizes = pages.map(() => limit);
  assert.deepEqual(plan(pages, pages.map(i=>i+'.JpG'), sizes), [pages]);
  assert.deepEqual(plan([4], ['test.jpeg'], [limit + 1]), [[4]]);
  assert.deepEqual(plan([], [], []), []);
  assert.equal(fineNeedsFiles([limit],[400000]),false);
  assert.equal(fineNeedsFiles([limit + 1],[400000]),true);
  assert.equal(fineNeedsFiles([limit],[400001]),true);
  assert.equal(fineNeedsFiles([limit],[400001],1000000),false);
});

test('the selected model window changes request grouping and consent together', async () => {
  const pages = Array.from({length:100}, (_, i)=>i);
  const paths = pages.map(i => i + '.webp');
  const sizes = pages.map(() => 125000);
  const weights = pages.map(() => 6000);
  assert.deepEqual(plan(pages,paths,sizes,weights,undefined,500000), [pages.slice(0,66), pages.slice(66)]);
  assert.deepEqual(plan(pages,paths,sizes,weights,undefined,1000000), [pages]);
  const fileIo = { async lstat() { return { size: 125000, isFile: () => true }; } };
  const { fineUploadPlan } = script.runInNewContext({ fileIo, finePageWeight:async()=>6000 });
  const host = { path: (_, i) => paths[i], ids: () => [] };
  assert.deepEqual({...await fineUploadPlan({pages:100},host)}, {count:2,files:true,waves:false});
  assert.deepEqual({...await fineUploadPlan({pages:100},host,undefined,1000000)}, {count:1,files:false,waves:false});
});

test('the visual budget admits an exact fit and isolates an exceptionally high resolution page', () => {
  const pages = [1, 4, 5, 8, 10];
  const paths = pages.map(i => i + '.jpeg');
  const sizes = pages.map(() => 100);
  assert.deepEqual(plan(pages, paths, sizes, [200000, 200000, 500000, 1000, 1500]),
    [[1, 4], [5], [8, 10]]);
  assert.throws(() => plan(pages, paths, sizes, [1]), /尺寸记录缺失/);
  for (const bad of [0, -1, 0.5, NaN, Infinity]) {
    assert.throws(() => plan(pages, paths, sizes, [1, 1, bad, 1, 1]), /第 6 页尺寸记录无效/);
  }
});

test('grouping keeps minimal contiguous request count for the token budget for varied page distributions', () => {
  let seed = 702;
  const draw = upper => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % upper;
  for (let trial = 0; trial < 250; trial++) {
    const pages = Array.from({ length: 1 + draw(80) }, (_, i) => 2 * i + 1);
    const paths = pages.map(i => i + '.png');
    const sizes = pages.map(() => 1 + draw(trial % 2 ? limit : 1000000));
    const weights = pages.map(() => 1 + draw(trial % 3 ? 60000 : 500000));
    const groups = plan(pages, paths, sizes, weights);
    assert.deepEqual(groups.flat(), pages);
    // Independent exhaustive search over valid last groups of each prefix.
    const minimum = [0];
    for (let to = 1; to <= pages.length; to++) {
      let tokens = 0;
      minimum.push(Infinity);
      for (let from = to - 1; from >= 0; from--) {
        tokens += Math.min(400000, weights[from]);
        if (tokens > 400000) break;
        minimum[to] = Math.min(minimum[to], minimum[from] + 1);
      }
    }
    assert.equal(groups.length, minimum.at(-1));
    for (const group of groups) {
      assert.ok(group.length);
      assert.ok(group.length === 1 || group.reduce((sum, page) => sum + weights[(page - 1) / 2], 0) <= 400000);
    }
  }
});

test('an invalid page anywhere in the book fails preflight without exposing local names', () => {
  for (const extension of ['gif', 'BMP', 'txt', 'jpg.tmp']) {
    assert.throws(() => plan([0, 12], ['one.png', 'private.' + extension], [1, 2]),
      error => /第 13 页.*JPEG/.test(error.message) && !error.message.includes('private'));
  }
  assert.throws(() => plan([0, 12], ['one.jpg', 'private.webp'], [limit, 25 * 1024 * 1024 + 1]),
    error => /第 13 页.*25 MiB.*保留原图/.test(error.message) && !error.message.includes('private'));
  assert.throws(() => plan([0, 0], ['a.jpg', 'b.jpeg'], [1, 2]), /重复/);
  assert.throws(() => plan([0], [], [1]), /缺失/);
  assert.throws(() => plan([0], ['a.jpg'], []), /缺失/);
  for (const index of [-1, 0.5, NaN]) assert.throws(() => plan([index], ['a.jpg'], [1]), /页码无效/);
  for (const size of [0, -2, NaN, 1.1]) assert.throws(() => plan([5], ['a.jpg'], [size]), /第 6 页大小无效/);
});

test('confirmation counts only the new images, including stable local hashes for older downloads', async () => {
  const paths = ['1.gif', '2.bmp', '3.jpg', '4.png', '5.webp'];
  const sizes = new Map([['2.bmp', 100], ['3.jpg', limit - 1], ['4.png', 1], ['5.webp', 1]]);
  const fileIo = { async lstat(path) { return { size: sizes.get(path), isFile: () => sizes.has(path) }; } };
  const { fineUploadPlan } = script.runInNewContext({ fileIo, finePageWeight:async()=>3000, mangaImageKey: async path => path === 'file://2.bmp' ? 'abc' : '' });
  const record = { site: 'e', pages: 5 };
  const host = { path: (_, index) => paths[index], ids: () => ['same', '', 'first', 'second', 'third'] };
  const base = { state: 'done', record, sheets: [{ done: true, imageId: 'same' }, { done: true, imageId: 'sha256-abc' },
    { done: false, imageId: 'third' }] };
  assert.deepEqual({...await fineUploadPlan(record, host, base)}, {count:1,files:true,waves:false});
  await assert.rejects(fineUploadPlan({ ...record, site: 'ex' }, host, base), /第 1 页/);
  await assert.rejects(fineUploadPlan(record, host), /第 1 页/);
});

const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0xab, 0xff, 0xd9]);
const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const webp = Buffer.from('RIFF\x08\x00\x00\x00WEBPVP8 ');

function setup(t, files, mode = '') {
  const open = new Map();
  const encoded = [];
  let reads = 0;
  const fileIo = {
    OpenMode: { READ_ONLY: 0, NOFOLLOW: 8 },
    async open(path, flags) {
      assert.equal(flags, 8);
      assert.ok(files.has(path));
      open.set(path, 0);
      return { fd: path };
    },
    async close({ fd }) { assert.ok(open.delete(fd)); },
    async stat(fd) {
      return { isFile: () => true, size: files.get(fd).length, mtime: mode === 'changed' && reads ? 2 : 1 };
    },
    async read(fd, bytes, { length }) {
      const pos = open.get(fd);
      reads++;
      if (mode === 'truncated') return 0;
      if (mode === 'failed') throw new Error('private path');
      assert.ok(length <= 256 * 1024);
      const count = Math.min(length, 60001);
      const n = files.get(fd).copy(Buffer.from(bytes), 0, pos, pos + count);
      open.set(fd, pos + n);
      return n;
    }
  };
  const util = { Base64Helper: class {
    async encodeToString(bytes) {
      encoded.push(bytes);
      if (mode === 'encode failed') throw new Error('private path');
      return Buffer.from(bytes).toString('base64');
    }
  } };
  t.after(() => {
    assert.equal(open.size, 0);
    assert.ok(encoded.every(b => b.every(v => !v)), 'raw buffers wiped');
  });
  const { fineImageInputs, fineOriginal } = script.runInNewContext({ fileIo, util });
  const inputs = (active = () => true, report = () => {}) =>
    fineImageInputs([...files.keys()], Array.from(files, (_, i) => 5 + 2 * i), active, report);
  return { inputs, fineOriginal, reads: () => reads };
}

test('Files uploads read raw bytes over the inline threshold and use the detected MIME type', async t => {
  const bytes = Buffer.concat([webp, Buffer.alloc(limit, 0x39)]);
  const { fineOriginal } = setup(t, new Map([['private.jpg', bytes]]), 'encode failed');
  const original = await fineOriginal('private.jpg', 5, bytes.length, () => true);
  assert.equal(original.mime, 'image/webp');
  assert.ok(bytes.equals(Buffer.from(original.data.buffer)));
  original.data.fill(0);
});

test('Files stops before upload for truncated, changed or misidentified originals', async t => {
  for (const [bytes, size, mode] of [[png,png.length,'truncated'],[png,png.length,'changed'],
    [jpeg,jpeg.length+1,''],[png,png.length-1,''],[Buffer.from('GIF89a'),6,'']]) {
    const { fineOriginal } = setup(t, new Map([['private.jpg', bytes]]), mode);
    await assert.rejects(fineOriginal('private.jpg', 5, size, () => true),
      error => /第 6 页/.test(error.message) && !/private/.test(error.message));
  }
});

test('data URLs preserve original bytes and use image signatures even when the filename is misleading', async t => {
  const files = new Map([['private.JPEG', Buffer.concat([jpeg, Buffer.alloc(850000, 0x95)])],
    ['two.jpg', png], ['three.png', webp]]);
  const { inputs, reads } = setup(t, files);
  const progress = [];
  const images = await inputs(() => true, (i, n) => progress.push([i, n]));
  assert.deepEqual(progress, [[1, 3], [2, 3], [3, 3]]);
  assert.ok(reads() > 8);
  const types = ['jpeg', 'png', 'webp'];
  assert.deepEqual(Array.from(images), Array.from(files.values(), (bytes, i) =>
    'data:image/' + types[i] + ';base64,' + bytes.toString('base64')));
});

test('disguised or unsupported originals never reach the API', async t => {
  for (const bytes of [Buffer.from('GIF89a'), Buffer.from('RIFFxxxxWAVE'), Buffer.from('<html>'), png.subarray(0, 4)]) {
    const { inputs } = setup(t, new Map([['private.jpg', bytes]]));
    await assert.rejects(inputs(), /第 6 页.*JPEG/);
  }
  const { inputs, reads } = setup(t, new Map());
  await assert.rejects(inputs(), /至少/);
  assert.equal(reads(), 0);
});

test('all 54 original images can be read into one request without transcoding', async t => {
  const files = new Map(Array.from({ length: 54 }, (_, i) => [i + '.jpg', jpeg]));
  const { inputs, reads } = setup(t, files);
  const images = await inputs();
  assert.equal(images.length, 54);
  assert.ok(images.every(url => url === 'data:image/jpeg;base64,' + jpeg.toString('base64')));
  assert.equal(reads(), 54);
});

test('size changes after planning cannot exceed the image group limit', async t => {
  const { inputs, reads } = setup(t, new Map([['one.jpg', jpeg], ['two.jpg', { length: limit }]]));
  await assert.rejects(inputs(), /第 8 页.*17 MiB/);
  assert.equal(reads(), 1);
});

test('read errors, truncation, mutation, encoding errors and cancellation close every file and mask paths', async t => {
  const files = new Map([['private.jpg', Buffer.concat([jpeg, Buffer.alloc(500000)])]]);
  for (const mode of ['failed', 'truncated', 'changed', 'encode failed']) {
    const { inputs } = setup(t, files, mode);
    await assert.rejects(inputs(), error => /第 6 页.*失败/.test(error.message) && !/private/.test(error.message));
  }
  const before = setup(t, files);
  await assert.rejects(before.inputs(() => false), /已停止/);
  assert.equal(before.reads(), 0);
  const during = setup(t, files);
  await assert.rejects(during.inputs(() => !during.reads()), /已停止/);
  assert.equal(during.reads(), 1);
});
