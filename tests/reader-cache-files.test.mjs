import assert from 'node:assert/strict';
import {
  closeSync, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync,
  rmSync, statSync, unlinkSync, writeFileSync, writeSync
} from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

// Run the production reader cache methods against local fixtures and real
// temporary files. Neither the network nor the ArkUI decoder is exercised.
const source = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8');
function method(name) {
  const start = source.search(new RegExp(`\\n  private (?:async )?${name}\\(`));
  assert.notEqual(start, -1, `Missing reader method ${name}`);
  const end = source.indexOf('\n  }', start);
  assert.notEqual(end, -1);
  return source.slice(start, end + 4);
}
const methods = [
  'readerExistingCachedImageUri', 'downloadReaderImageToCache', 'imageResponseBytes',
  'stringToArrayBuffer', 'readableErrorMessage'
];
const harness = stripTypeScriptTypes(`(() => {
  ${source.split('\n').find(line => line.startsWith('const DOWNLOAD_IMAGE_RESPONSE_MAX_BYTES:'))}
  return new class {
    ${methods.map(method).join('\n')}
  }();
})()`);

const page = { pageIndex: 2, pageUrl: 'https://gallery.example/page/3',
  imageUrl: 'https://cdn.example/image.png', originImageUrl: 'https://gallery.example/original/3' };
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
function response(bytes = image, header = {}, responseCode = 200) {
  return { responseCode, result: Uint8Array.from(bytes).buffer, header };
}

function fixture(t, { responses = [], original, writes = [], renameError = false, shortStat = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'reader-cache-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'page.png');
  const events = [];
  const reader = vm.runInNewContext(harness, {
    AppNetworkProxy: { requestProxy: () => false },
    NativeEhClient: { fetchOriginalImageUrl: () => original },
    http: {
      RequestMethod: { GET: 'GET' }, HttpDataType: { ARRAY_BUFFER: 'ARRAY_BUFFER' },
      createHttp: () => ({
        request() { events.push('request'); return responses.shift() ?? response(); },
        destroy() { events.push('destroy'); }
      })
    },
    fileIo: {
      OpenMode: { READ_WRITE: 1, CREATE: 2, TRUNC: 4 },
      accessSync: existsSync,
      statSync(target) {
        if (typeof target !== 'number') return statSync(target);
        const stat = fstatSync(target);
        if (shortStat) stat.size--;
        return stat;
      },
      openSync(temp) { events.push('open'); return { fd: openSync(temp, 'w') }; },
      writeSync(fd, data, options) {
        assert.equal(options.length, data.byteLength);
        const count = writes.shift() ?? data.byteLength;
        return writeSync(fd, Buffer.from(data), 0, count);
      },
      closeSync(file) { closeSync(file.fd); },
      renameSync(from, to) {
        if (renameError) throw new Error('rename failed');
        renameSync(from, to);
      },
      unlinkSync
    }
  });
  Object.assign(reader, {
    readerCacheEpoch: 1, readerImageCache: new Map(),
    readerGalleryCacheDir: () => dir, ensureLocalDirectory: existsSync,
    readerCookieHeader: () => '', readerDownloadedImageUri: () => '',
    readerImageCacheKey: () => 'page', readerSelectedImageUrl: () => page.imageUrl,
    readerImageCachePath: () => path, fileUri: value => `file://${value}`,
    scheduleCacheMaintenance: () => events.push('maintenance')
  });
  return { reader, path, events, lookup: () => reader.readerExistingCachedImageUri(page),
    download: (url = page.imageUrl) => reader.downloadReaderImageToCache(page, url, 'page', path) };
}

for (const [name, invalid] of [
  ['redirect', response(image, {}, 302)],
  ['partial response', response(image, {}, 206)],
  ['empty response', response([])],
  ['HTML body', response(Buffer.from('  <!DOCTYPE html><html>login</html>'))],
  ['text error', response(image, { 'Content-Type': 'text/plain' })],
  ['JSON error', response(image, { 'content-type': 'application/json' })],
  ['truncated response', response(image, { 'Content-Length': image.length + 1 })]
]) {
  test(`reader rejects ${name} before opening a file`, async t => {
    const f = fixture(t, { responses: [invalid] });
    await assert.rejects(f.download());
    assert.deepEqual(f.events, ['request', 'destroy']);
    assert.equal(f.lookup(), '');
    assert.equal(f.reader.readerImageCache.size, 0);
  });
}

test('short writes complete before publication and a subsequent cache lookup reuses the same file', async t => {
  const f = fixture(t, { writes: [4, 8],
    responses: [response(image, { 'Content-Encoding': 'gzip', 'Content-Length': image.length + 1 })] });
  writeFileSync(f.path, 'old');
  const uri = await f.download();
  assert.equal(uri, `file://${f.path}`);
  assert.deepEqual(readFileSync(f.path), image);
  assert.equal(f.lookup(), uri);
  f.reader.readerImageCache.clear();
  assert.equal(f.lookup(), uri);
  assert.deepEqual(f.events, ['request', 'open', 'maintenance', 'destroy']);
  f.reader.readerDownloadedImageUri = () => 'file://downloaded';
  assert.equal(f.lookup(), 'file://downloaded');
});

for (const [name, options] of [
  ['stalled write', { writes: [4, 0] }],
  ['incomplete file', { shortStat: true }],
  ['failed rename', { renameError: true }]
]) {
  test(`${name} preserves the previous reader file and removes the temporary file`, async t => {
    const f = fixture(t, options);
    writeFileSync(f.path, 'old');
    await assert.rejects(f.download());
    assert.equal(readFileSync(f.path, 'utf8'), 'old');
    assert.equal(existsSync(`${f.path}.tmp`), false);
    assert.deepEqual(f.events, ['request', 'open', 'destroy']);
    assert.equal(f.reader.readerImageCache.size, 0);
  });
}

test('cached URIs are discarded if files disappear, become empty, or are replaced by directories', async t => {
  const f = fixture(t);
  await f.download();
  for (const invalidate of [() => writeFileSync(f.path, ''), () => unlinkSync(f.path),
    () => { unlinkSync(f.path); mkdirSync(f.path); }]) {
    writeFileSync(f.path, image);
    assert.ok(f.lookup());
    invalidate();
    assert.equal(f.lookup(), '');
    assert.equal(f.reader.readerImageCache.size, 0);
    assert.equal(f.lookup(), '');
  }
});

test('an old image response cannot overwrite a completed download in the new session', async t => {
  const old = Promise.withResolvers();
  const f = fixture(t, { responses: [old.promise, response()] });
  const delayed = f.download();
  f.reader.readerCacheEpoch++;
  const current = await f.download();
  old.resolve(response(Buffer.from('late response')));
  await assert.rejects(delayed, /取消/);
  assert.deepEqual(readFileSync(f.path), image);
  assert.equal(f.lookup(), current);
  assert.deepEqual(f.events, ['request', 'request', 'open', 'maintenance', 'destroy', 'destroy']);
});

test('clearing cache during original URL resolution prevents the stale image request from starting', async t => {
  const original = Promise.withResolvers();
  const f = fixture(t, { original: original.promise });
  const delayed = f.download(page.originImageUrl);
  f.reader.readerCacheEpoch++;
  original.resolve('https://cdn.example/original.png');
  await assert.rejects(delayed, /取消/);
  assert.deepEqual(f.events, []);
  assert.equal(f.lookup(), '');
});
