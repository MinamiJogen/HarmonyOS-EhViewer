import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { constants, readFileSync, renameSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../entry/src/main/ets/reader/translation/MangaCache.ets', import.meta.url), 'utf8');
const script = new vm.Script(stripTypeScriptTypes(source.replace(/^import .+;$/gm, '').replace(/^export /gm, '') +
  '\n;({ mangaCacheRoot, mangaImageKey, readMangaCache, writeMangaCache, removeMangaCache })'));
const rows = [{ x: 0.13, y: 0.21, width: 0.43, height: 0.12, text: '我们回家吧！' }];
const key = 'c'.repeat(64);
const grant = 'file://docs/storage/Download/My%20Book/01.jpg';
const active = () => true;

// Real files and atomic renames, with ArkTS imports mapped to the equivalent host APIs.
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'manga-cache-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const state = { dir, chunks: [], opened: [], reads: 0 };
  const handles = new Map();
  const fsCall = async promise => {
    try {
      return await promise;
    } catch (error) {
      if (error.code === 'ENOENT') error.code = 13900002;
      if (error.code === 'EEXIST') error.code = 13900015;
      throw error;
    }
  };
  const fileIo = {
    OpenMode: { READ_ONLY: constants.O_RDONLY, WRITE_ONLY: constants.O_WRONLY,
      CREATE: constants.O_CREAT, TRUNC: constants.O_TRUNC },
    mkdir: path => fsCall(mkdir(path)),
    lstat: path => fsCall(lstat(path)),
    async open(path, flags) {
      state.opened.push(path);
      const file = await open(path === grant ? join(dir, '01.jpg') : path, flags);
      handles.set(file.fd, file);
      return file;
    },
    async read(fd, data) {
      if (state.readError) throw new Error('document access revoked');
      return (await handles.get(fd).read(new Uint8Array(data))).bytesRead;
    },
    async readText(path, options) {
      state.reads++;
      return (await readFile(path)).subarray(0, options.length).toString();
    },
    async write(fd, data) {
      const { bytesWritten } = await handles.get(fd).write(new Uint8Array(data));
      if (state.hold) await state.hold();
      return state.shortWrite ? bytesWritten - 1 : bytesWritten;
    },
    async close(file) {
      handles.delete(file.fd);
      await file.close();
    },
    renameSync, unlink: path => fsCall(unlink(path))
  };
  const host = {
    fileIo,
    hash: { hash: async (path, algorithm) =>
      createHash(algorithm).update(await readFile(path)).digest('hex').toUpperCase() },
    cryptoFramework: {
      createMd(algorithm) {
        const digest = createHash(algorithm);
        return {
          async update({ data }) {
            state.chunks.push(data.byteLength);
            digest.update(data);
          },
          async digest() { return { data: digest.digest() }; }
        };
      }
    },
    util: { generateRandomUUID: randomUUID, TextEncoder: class { encodeInto(s) { return new TextEncoder().encode(s); } } }
  };
  const start = () => script.runInNewContext({ ...host });
  const api = start();
  const root = api.mangaCacheRoot(dir);
  const path = join(root, key + '.json');
  return { ...api, dir, root, path, state, handles, start };
}

test('one content key follows copies, document grants and renamed pages, never a reused file name', async t => {
  const { dir, mangaImageKey, state, handles } = await fixture(t);
  const bytes = Buffer.alloc(1024 * 1024 + 23, 84);
  const path = join(dir, 'cache path #1.jpg');
  await writeFile(path, bytes);
  await writeFile(join(dir, '01.jpg'), bytes);
  const expected = createHash('sha256').update(bytes).digest('hex');
  assert.equal(await mangaImageKey('file://' + path), expected);
  assert.equal(await mangaImageKey(grant), expected);
  assert.deepEqual(state.opened, [grant]);
  assert.ok(state.chunks.length > 1);
  assert.equal(state.chunks.reduce((a, b) => a + b), bytes.length);
  assert.equal(handles.size, 0);
  bytes[bytes.length - 1]++;
  await writeFile(path, bytes);
  assert.notEqual(await mangaImageKey('file://' + path), expected);
  state.readError = true;
  assert.equal(await mangaImageKey(grant), '');
  assert.equal(handles.size, 0);
  for (const invalid of ['', 'file://host/01.jpg', 'https://example.invalid', 'file:///a\0b', 'file:///a/../b']) {
    assert.equal(await mangaImageKey(invalid), '');
  }
});

test('a cold reader restores only captions and boxes, then removes just that image', async t => {
  const { dir, root, path, start, writeMangaCache } = await fixture(t);
  const other = '1'.repeat(64);
  assert.equal(root, dir + '/manga-translations');
  const extra = { ...rows[0], source: 'private text', uri: grant, model: 'my-model' };
  assert.equal(await writeMangaCache(dir, key, [extra], active), true);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { regions: rows, partial: false });
  assert.equal(await writeMangaCache(dir, other, rows, active), true);
  const reader = start();
  assert.deepEqual(structuredClone(await reader.readMangaCache(dir, key)), { regions: rows, partial: false });
  assert.equal(await reader.removeMangaCache(dir, key), true);
  assert.equal(await reader.removeMangaCache(dir, key), true);
  assert.deepEqual(structuredClone(await reader.readMangaCache(dir, key)), { regions: [], partial: false });
  assert.deepEqual(structuredClone(await reader.readMangaCache(dir, other)), { regions: rows, partial: false });
  assert.deepEqual(await readdir(root), [other + '.json']);
});

test('completed entries retain every occurrence and strip extra fields', async t => {
  const { dir, root, path, start } = await fixture(t);
  const other = { ...rows[0], y: 0.63 };
  await mkdir(root);
  await writeFile(path, JSON.stringify({ regions: [{ ...rows[0], source: 'raw OCR', uri: grant }, other], partial: false }));
  assert.deepEqual(structuredClone(await start().readMangaCache(dir, key)),
    { regions: [...rows, other], partial: false });
});

test('partial captions survive restart for offline use and a completed retry clears the partial flag', async t => {
  const { dir, path, start, writeMangaCache } = await fixture(t);
  const pending = { ...rows[0], source: 'raw OCR', uri: grant, model: 'my-model' };
  assert.equal(await writeMangaCache(dir, key, [pending], active, true), true);
  const partial = { regions: rows, partial: true };
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), partial);
  const reader = start();
  assert.deepEqual(structuredClone(await reader.readMangaCache(dir, key)), partial);
  const complete = [...rows, { ...rows[0], y: 0.6, text: '好啊。' }];
  assert.equal(await reader.writeMangaCache(dir, key, complete, active, false), true);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { regions: complete, partial: false });
  assert.deepEqual(structuredClone(await start().readMangaCache(dir, key)), { regions: complete, partial: false });
});

test('invalid partial records cannot insert unsafe captions or overwrite a saved partial page', async t => {
  const { dir, path, writeMangaCache, readMangaCache } = await fixture(t);
  const invalid = [...rows, { ...rows[0], width: 2 }];
  assert.equal(await writeMangaCache(dir, key, rows, active, true), true);
  assert.equal(await writeMangaCache(dir, key, invalid, active, true), false);
  assert.deepEqual(structuredClone(await readMangaCache(dir, key)), { regions: rows, partial: true });
  for (const record of [rows, { regions: rows }, { partial: true }, { partial: true, regions: invalid },
    { partial: 'true', regions: rows }, { partial: null, regions: rows }]) {
    await writeFile(path, JSON.stringify(record));
    assert.equal((await readMangaCache(dir, key)).regions.length, 0);
  }
});

test('clearing while a new write is pending never resurrects the cleared result', async t => {
  const { dir, root, readMangaCache, writeMangaCache, removeMangaCache, state, handles } = await fixture(t);
  assert.equal(await writeMangaCache(dir, key, rows, active), true);
  let current = true;
  const ready = Promise.withResolvers(), gate = Promise.withResolvers();
  state.hold = () => { ready.resolve(); return gate.promise; };
  const pending = writeMangaCache(dir, key, [{ ...rows[0], text: '新译文' }], () => current);
  await ready.promise;
  assert.deepEqual(structuredClone(await readMangaCache(dir, key)), { regions: rows, partial: false });
  current = false;
  assert.equal(await removeMangaCache(dir, key), true);
  gate.resolve();
  assert.equal(await pending, false);
  assert.equal(handles.size, 0);
  assert.deepEqual(await readdir(root), []);
});

test('a short write never replaces a completed page or leaves a staging file', async t => {
  const { dir, root, path, writeMangaCache, state, handles } = await fixture(t);
  assert.equal(await writeMangaCache(dir, key, rows, active), true);
  state.shortWrite = true;
  assert.equal(await writeMangaCache(dir, key, [{ ...rows[0], text: '您好' }], active), false);
  assert.equal(handles.size, 0);
  assert.deepEqual(await readdir(root), [key + '.json']);
  assert.deepEqual(JSON.parse(await readFile(path, 'utf8')), { regions: rows, partial: false });
});

test('bad keys, invalid geometry, corrupt JSON and oversized records never reach the overlay', async t => {
  const { dir, root, path, state, mangaCacheRoot, readMangaCache, writeMangaCache, removeMangaCache } = await fixture(t);
  for (const invalid of ['', '/', 'relative', '/a/../b', '/a/./b', '//a', '/a\0b']) {
    assert.equal(mangaCacheRoot(invalid), '');
  }
  for (const invalid of ['', '../model', key + '.json', key.slice(1), key.toUpperCase()]) {
    assert.equal(await writeMangaCache(dir, invalid, rows, active), false);
    assert.equal((await readMangaCache(dir, invalid)).regions.length, 0);
    assert.equal(await removeMangaCache(dir, invalid), false);
  }
  assert.deepEqual(await readdir(dir), []);
  await mkdir(root);
  await writeFile(path, 'x'.repeat(1024 * 1024));
  assert.equal((await readMangaCache(dir, key)).regions.length, 0);
  assert.equal(state.reads, 0);
  await writeFile(path, '{');
  assert.equal((await readMangaCache(dir, key)).regions.length, 0);
  for (const bad of [null, {}, [], [null], [{ ...rows[0], text: '' }], [{ ...rows[0], text: '字'.repeat(721) }],
    [rows[0], { ...rows[0], x: -1 }], [{ ...rows[0], width: NaN }], [{ ...rows[0], x: '0' }],
    [{ ...rows[0], y: 1 }], Array(257).fill(rows[0]), Array(256).fill({ ...rows[0], text: '字'.repeat(700) })]) {
    assert.equal(await writeMangaCache(dir, key, bad, active), false);
    await writeFile(path, JSON.stringify({ regions: bad, partial: false }));
    assert.equal((await readMangaCache(dir, key)).regions.length, 0);
  }
});

test('an unexpected symlink cannot redirect reads, writes or deletes to a different cache', async t => {
  const { dir, root, readMangaCache, writeMangaCache, removeMangaCache } = await fixture(t);
  const target = join(dir, key + '.json');
  await writeFile(target, JSON.stringify({ regions: rows, partial: false }));
  await symlink(dir, root);
  assert.equal((await readMangaCache(dir, key)).regions.length, 0);
  assert.equal(await writeMangaCache(dir, key, rows, active), false);
  assert.equal(await removeMangaCache(dir, key), false);
  assert.deepEqual(JSON.parse(await readFile(target, 'utf8')), { regions: rows, partial: false });
});
