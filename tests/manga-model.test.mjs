import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

// Execute the production import logic with simulated picker grants and file metadata.
// Device I/O and hashing performance still require a device and the real model.
const source = readFileSync(new URL('../entry/src/main/ets/reader/translation/MangaModel.ets', import.meta.url), 'utf8');
const script = stripTypeScriptTypes(`(() => {
  ${source.replace(/^import .+;\s*$/gm, '').replace(/\bexport /g, '')}
  return { MANGA_MODEL_NAME, mangaModelPath, hasMangaModel, importMangaModel, removeMangaModel };
})()`);
const root = '/private/files';
const context = { filesDir: root };
const uri = 'file://docs/user/private%20name.gguf';
const name = 'HY-MT1.5-1.8B-Q4_K_M.gguf';
const destination = `${root}/${name}`;
const temporary = destination + '.importing';
const model = {
  size: 1133080512,
  sha256: '4383AC0C3C8E476DE98FF979C2A3F069F8C4FB385E7860CF2D28DA896CC477C7'
};

function fixture() {
  const state = { selected: [uri], source: model, closed: 0, picks: [], copied: 0, hashed: [], renamed: 0 };
  const files = new Map();
  const denied = Object.assign(new Error(`private details: ${uri} ${root}`), { code: 13900012 });
  const stat = (path) => {
    const info = path === 17 ? state.source : files.get(path);
    if (!info) throw new Error('missing');
    return { size: info.size, isFile: () => !info.directory };
  };
  const api = vm.runInNewContext(script, {
    picker: {
      DocumentViewPicker: class {
        constructor(ability) { assert.equal(ability, context); }
        async select(options) {
          state.picks.push(structuredClone(options));
          if (state.fail === 'select') throw denied;
          return state.selected;
        }
      }
    },
    fileIo: {
      OpenMode: { READ_ONLY: 0 },
      async open(path, flags) {
        assert.equal(path, uri);
        assert.equal(flags, 0);
        if (state.fail === 'open') throw denied;
        return { fd: 17 };
      },
      async close(file) {
        assert.equal(file.fd, 17);
        state.closed++;
        if (state.fail === 'close') throw denied;
      },
      lstatSync: stat,
      async stat(path) { return stat(path); },
      async copyFile(fd, path) {
        assert.equal(fd, 17);
        assert.equal(path, temporary);
        assert.equal(files.has(path), false);
        state.copied++;
        files.set(path, { ...(state.copy ?? state.source) });
        if (state.fail === 'copy') throw denied;
      },
      async rename(from, to) {
        assert.equal(from, temporary);
        assert.equal(to, destination);
        assert.deepEqual(state.hashed[0], temporary);
        if (state.fail === 'rename') throw denied;
        state.renamed++;
        files.set(to, files.get(from));
        files.delete(from);
      },
      async unlink(path) {
        assert.ok([temporary, destination].includes(path));
        if (state.fail === 'unlink') throw denied;
        if (!files.delete(path)) throw Object.assign(new Error('missing'), { code: 13900002 });
      }
    },
    hash: {
      async hash(path, algorithm) {
        state.hashed.push(path);
        assert.equal(algorithm, 'sha256');
        if (state.fail === 'hash') throw denied;
        if (state.pending) await state.pending;
        return files.get(path).sha256;
      }
    }
  });
  return { ...api, state, files };
}

test('imports exactly one local GGUF by fd, verifies the staged copy and publishes it once', async () => {
  const m = fixture();
  assert.equal(m.MANGA_MODEL_NAME, name);
  assert.equal(m.mangaModelPath(root), destination);
  m.files.set(temporary, { size: 42 });
  assert.equal(m.hasMangaModel(root), false);
  assert.equal(await m.importMangaModel(context), true);
  assert.deepEqual(m.state.picks, [{ maxSelectNumber: 1, fileSuffixFilters: ['.gguf'] }]);
  assert.deepEqual(m.state.hashed, [temporary]);
  assert.equal(m.state.closed, 1);
  assert.equal(m.state.renamed, 1);
  assert.deepEqual([...m.files], [[destination, model]]);
  assert.equal(m.hasMangaModel(root), true);

  const first = m.files.get(destination);
  assert.equal(await m.importMangaModel(context), true);
  assert.equal(m.files.get(destination), first);
  assert.equal(m.state.renamed, 1);
  assert.equal(m.files.has(temporary), false);
});

test('cancelling the picker leaves local files untouched and allows a retry', async () => {
  const m = fixture();
  m.state.selected = [];
  assert.equal(await m.importMangaModel(context), false);
  assert.equal(m.state.copied, 0);
  assert.equal(m.state.closed, 0);
  assert.equal(m.files.size, 0);
  m.state.selected = [uri];
  assert.equal(await m.importMangaModel(context), true);
});

test('wrong source, partial copy or changed contents never replace a valid model', async () => {
  for (const [target, data] of [['source', { size: 1 }], ['source', { ...model, directory: true }],
    ['copy', { ...model, size: model.size - 1 }], ['copy', { ...model, sha256: '0'.repeat(64) }]]) {
    const m = fixture();
    m.files.set(destination, model);
    m.state[target] = data;
    await assert.rejects(m.importMangaModel(context), /模型不匹配或文件损坏/);
    assert.equal(m.state.copied, target === 'source' ? 0 : 1);
    assert.equal(m.state.closed, 1);
    assert.equal(m.state.renamed, 0);
    assert.equal(m.files.get(destination), model);
    assert.equal(m.files.has(temporary), false);
  }
});

test('picker and filesystem failures hide paths, clean up, release handles and unlock retry', async () => {
  for (const stage of ['select', 'open', 'copy', 'close', 'hash', 'rename']) {
    const m = fixture();
    const previous = { ...model, sha256: '1'.repeat(64) };
    m.files.set(destination, previous);
    m.state.fail = stage;
    await assert.rejects(m.importMangaModel(context), (error) => {
      assert.match(error.message, /模型/);
      assert.doesNotMatch(error.message, /private|file:\/\//);
      return true;
    });
    assert.equal(m.state.closed, ['select', 'open'].includes(stage) ? 0 : 1);
    assert.equal(m.files.get(destination), previous);
    assert.equal(m.files.has(temporary), false);
    m.state.fail = undefined;
    assert.equal(await m.importMangaModel(context), true);
    assert.deepEqual(m.files.get(destination), model);
  }
});

test('no second picker or removal can race the pending integrity check', async () => {
  const m = fixture();
  const { promise, resolve } = Promise.withResolvers();
  m.state.pending = promise;
  const first = m.importMangaModel(context);
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(m.state.hashed, [temporary]);
  assert.equal(m.hasMangaModel(root), false);
  await assert.rejects(m.importMangaModel(context), /稍后再试/);
  await assert.rejects(m.removeMangaModel(root), /稍后再试/);
  assert.equal(m.state.picks.length, 1);
  resolve();
  assert.equal(await first, true);
  await m.removeMangaModel(root);
  assert.equal(m.hasMangaModel(root), false);
});

test('removal is idempotent, affects only private model files and reports failures without paths', async () => {
  const m = fixture();
  for (const invalid of ['', '/', 'relative', '/files/../other', 'file://docs']) {
    assert.equal(m.hasMangaModel(invalid), false);
    await assert.rejects(m.removeMangaModel(invalid), /目录/);
  }
  m.files.set(destination, { size: 123 });
  assert.equal(m.hasMangaModel(root), false);
  m.files.set(destination, { ...model, directory: true });
  assert.equal(m.hasMangaModel(root), false);
  m.files.set(destination, model);
  m.files.set(temporary, model);
  m.files.set(uri, model);
  m.files.set(root + '/other.gguf', model);
  m.state.fail = 'unlink';
  await assert.rejects(m.removeMangaModel(root), /无法清理本地翻译模型文件/);
  assert.equal(m.files.get(destination), model);
  m.state.fail = undefined;
  await m.removeMangaModel(root);
  await m.removeMangaModel(root);
  assert.deepEqual([...m.files.keys()], [uri, root + '/other.gguf']);
});
