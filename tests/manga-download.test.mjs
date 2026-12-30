import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const sources = ['MangaModel', 'MangaDownload'].map(name => readFileSync(
  new URL('../entry/src/main/ets/reader/translation/' + name + '.ets', import.meta.url), 'utf8')
  .replace(/^import [^;]+;/gm, '').replace(/^export /gm, '')).join('\n');
const script = new vm.Script(stripTypeScriptTypes(`
  ${sources}
  ({ mangaDownload, hasMangaModel, importMangaModel, removeMangaModel })
`));
const context = { filesDir: '/private/files' };
const name = 'HY-MT1.5-1.8B-Q4_K_M.gguf';
const destination = context.filesDir + '/' + name;
const temporary = destination + '.download';
const marker = temporary + '.id';
const model = {
  size: 1133080512,
  sha256: '4383AC0C3C8E476DE98FF979C2A3F069F8C4FB385E7860CF2D28DA896CC477C7'
};
const tick = () => new Promise(resolve => setImmediate(resolve));
const missing = code => Object.assign(new Error('missing'), { code });
const State = { INITIALIZED: 0, WAITING: 16, RUNNING: 32, RETRYING: 33, PAUSED: 48,
  STOPPED: 49, COMPLETED: 64, FAILED: 65, REMOVED: 80 };

// Keep files and the OS task outside the VM. A restart loses JS instances and
// listeners, but a background download may still be writing to its private path.
function fixture() {
  const files = new Map(), tasks = new Map();
  const state = { created: [], removed: [], renamed: [], hashed: [], free: model.size * 2 };
  const stat = path => {
    const file = files.get(path);
    if (!file) throw missing(13900002);
    return { size: file.size, isFile: () => true };
  };
  const fileIo = {
    OpenMode: { CREATE: 1, WRITE_ONLY: 2, TRUNC: 4 },
    accessSync: path => files.has(path),
    async open(path, flags) {
      assert.equal(path, marker);
      assert.equal(flags, 7);
      files.set(path, '');
      return { fd: 17 };
    },
    async write(fd, data) {
      assert.equal(fd, 17);
      files.set(marker, data);
      return data.length;
    },
    async readText(path) {
      if (!files.has(path)) throw missing(13900002);
      return files.get(path);
    },
    async close(file) { assert.equal(file.fd, 17); },
    lstatSync: stat,
    async stat(path) { return stat(path); },
    async unlink(path) {
      if (!files.delete(path)) throw missing(13900002);
    },
    async rename(from, to) {
      stat(from);
      state.renamed.push([from, to]);
      files.set(to, files.get(from));
      files.delete(from);
    }
  };
  const hash = {
    async hash(path, algorithm) {
      state.hashed.push([path, algorithm]);
      if (state.pending) await state.pending;
      return files.get(path).sha256;
    }
  };

  class Task {
    listeners = new Map();
    progress = { state: State.INITIALIZED, processed: 0, sizes: [model.size], index: 0 };
    constructor(config) {
      this.tid = String(state.created.length + 100);
      this.config = config;
      state.created.push(this);
      tasks.set(this.tid, this);
    }
    on(event, listener) { this.listeners.set(event, listener); }
    off(event) { this.listeners.delete(event); }
    async start() {
      assert.equal(files.get(marker), this.tid);
      this.progress.state = State.RUNNING;
      files.set(this.config.saveas, { size: 0 });
    }
    async resume() { await this.emit('resume', State.RUNNING); }
    async pause() { await this.emit('pause', State.PAUSED); }
    async emit(event, status, file) {
      if (file) files.set(this.config.saveas, file);
      this.progress = { ...this.progress, state: status, processed: file?.size ?? this.progress.processed };
      this.listeners.get(event)?.(this.progress);
      await tick();
    }
  }
  const get = id => {
    if (!tasks.has(id)) throw missing(21900006);
    return tasks.get(id);
  };
  const agent = {
    Action: { DOWNLOAD: 0 }, Mode: { BACKGROUND: 0 }, Network: { ANY: 0, WIFI: 1 }, State,
    async create(ability, config) {
      assert.equal(ability, context);
      return new Task(config);
    },
    async getTask(ability, id) {
      assert.equal(ability, context);
      return get(id);
    },
    async show(id) {
      const task = get(id);
      return { ...task.config, tid: id, progress: task.progress };
    },
    async remove(id) {
      const task = get(id);
      state.removed.push(id);
      tasks.delete(id);
      task.listeners.clear();
    }
  };
  function restart() {
    for (const task of tasks.values()) task.listeners.clear();
    const api = script.runInNewContext({
      fileIo, hash, request: { agent }, canIUse: () => state.supported !== false,
      statfs: { getFreeSize: async () => state.free },
      AppStorage: { setOrCreate: (key, value) => { state.ui = structuredClone(value); } }
    });
    return { ...api, download: api.mangaDownload };
  }
  return { agent, files, state, tasks, restart, ...restart() };
}

test('one tap queues one anonymous background transfer into private storage and verifies before publishing', async () => {
  const { agent, download, state, files, hasMangaModel, removeMangaModel } = fixture();
  await download.restore(context);
  assert.equal(state.created.length, 0);
  await download.start(context);
  assert.equal(state.created.length, 1);
  const [task] = state.created;
  const { config } = task;
  assert.equal(config.mode, agent.Mode.BACKGROUND);
  assert.equal(config.action, agent.Action.DOWNLOAD);
  assert.equal(config.network, agent.Network.WIFI);
  assert.equal(config.metered, false);
  assert.equal(config.roaming, false);
  assert.equal(config.redirect, true);
  assert.equal(config.url, 'https://modelscope.cn/models/Tencent-Hunyuan/HY-MT1.5-1.8B-GGUF/' +
    'resolve/acac2122e32c8d7e6221fb135f918f6e6c87ce49/' + name);
  assert.equal(config.proxy, undefined);
  assert.doesNotMatch(JSON.stringify(config.headers ?? {}), /cookie|authorization/i);
  assert.equal(config.saveas, temporary);
  assert.equal(task.progress.state, State.RUNNING);
  await task.emit('progress', State.RUNNING, { size: model.size / 2 });
  assert.equal(state.ui.percent, 50);
  assert.equal(state.ui.active, true);
  assert.equal(state.ui.cancellable, true);

  const gate = Promise.withResolvers();
  state.pending = gate.promise;
  await task.emit('completed', State.COMPLETED, model);
  assert.match(state.ui.message, /校验/);
  assert.equal(state.ui.cancellable, false);
  assert.deepEqual(state.hashed, [[config.saveas, 'sha256']]);
  assert.equal(hasMangaModel(context.filesDir), false);
  await assert.rejects(removeMangaModel(context.filesDir), /稍后再试/);
  gate.resolve();
  await tick();
  assert.equal(state.ui.active, false);
  assert.equal(state.ui.message, '');
  assert.deepEqual(state.renamed, [[config.saveas, destination]]);
  assert.deepEqual([...files], [[destination, model]]);
  assert.equal(hasMangaModel(context.filesDir), true);
  await removeMangaModel(context.filesDir);
  assert.equal(files.size, 0);
});

test('short files and incorrect SHA-256 never become usable models and allow retry', async () => {
  for (const file of [{ size: model.size - 1 }, { ...model, sha256: '0'.repeat(64) }]) {
    const { download, state, files, hasMangaModel } = fixture();
    await download.start(context);
    await state.created[0].emit('completed', State.COMPLETED, file);
    assert.equal(state.hashed.length, file.size === model.size ? 1 : 0);
    assert.equal(state.renamed.length, 0);
    assert.equal(hasMangaModel(context.filesDir), false);
    assert.match(state.ui.message, /大小|校验/);
    assert.equal(files.size, 0);
    await download.start(context);
    assert.equal(state.created.length, 2);
    await download.cancel();
  }
});

test('cancel releases the active task, temporary files and model lock', async () => {
  const { download, state, files, tasks, importMangaModel, removeMangaModel } = fixture();
  await download.start(context);
  const [task] = state.created;
  await task.emit('progress', State.RUNNING, { size: 200 });
  await assert.rejects(importMangaModel(context), /稍后再试/);
  await assert.rejects(removeMangaModel(context.filesDir), /稍后再试/);
  const late = task.listeners.get('completed');
  await download.cancel();
  assert.equal(state.ui.active, false);
  assert.equal(tasks.size, 0);
  assert.deepEqual(state.removed, [task.tid]);
  assert.equal(files.size, 0);
  await download.start(context);
  assert.equal(state.created.length, 2);
  late({ ...task.progress, state: State.COMPLETED });
  await tick();
  assert.equal(tasks.size, 1);
  assert.equal(state.hashed.length, 0);
  await download.cancel();
  await removeMangaModel(context.filesDir);
});

test('a failed transfer cleans up the partial download and leaves other files alone', async () => {
  const { download, state, files, tasks, removeMangaModel } = fixture();
  files.set('/private/files/other', { size: 42 });
  await download.start(context);
  await state.created[0].emit('failed', State.FAILED, { size: 1 });
  assert.match(state.ui.message, /失败/);
  assert.equal(tasks.size, 0);
  assert.equal(state.hashed.length, 0);
  assert.deepEqual([...files.keys()], ['/private/files/other']);
  await removeMangaModel(context.filesDir);
});

test('restarting the app reattaches to an existing task and handles completion while away', async () => {
  for (const finished of [false, true]) {
    const { download, restart, state, files } = fixture();
    await download.start(context);
    const [task] = state.created;
    await task.emit('progress', State.RUNNING, { size: 200 });
    const next = restart();
    if (finished) await task.emit('completed', State.COMPLETED, model);
    await next.download.restore(context);
    if (!finished) {
      await assert.rejects(next.removeMangaModel(context.filesDir), /稍后再试/);
      await task.emit('completed', State.COMPLETED, model);
    }
    await tick();
    assert.equal(state.created.length, 1);
    assert.equal(state.hashed.length, 1);
    assert.deepEqual([...files], [[destination, model]]);
  }
});

test('Wi-Fi waiting, pause and resume preserve the transfer, metered use requires explicit selection', async () => {
  const { agent, download, state } = fixture();
  await Promise.all([download.start(context), download.start(context)]);
  assert.equal(state.created.length, 1);
  const [task] = state.created;
  await task.emit('wait', State.WAITING);
  assert.match(state.ui.message, /Wi-Fi/);
  await task.emit('progress', State.RUNNING, { size: model.size / 4 });
  await download.pause();
  assert.equal(state.ui.paused, true);
  await download.resume();
  assert.equal(state.ui.paused, false);
  assert.equal(state.ui.percent, 25);
  assert.equal(state.created.length, 1);
  await download.cancel();
  await download.start(context, false);
  const config = state.created[1].config;
  assert.equal(config.network, agent.Network.ANY);
  assert.equal(config.metered, true);
  assert.equal(config.roaming, false);
  await download.cancel();
});

test('insufficient space and an already installed model avoid network requests, oversized transfers stop early', async () => {
  const { download, state, files, tasks } = fixture();
  state.free = model.size - 1;
  await download.start(context);
  assert.match(state.ui.message, /空间/);
  state.free = model.size * 2;
  files.set(destination, model);
  await download.start(context);
  assert.equal(state.created.length, 0);
  assert.equal(files.get(destination), model);
  files.delete(destination);
  await download.start(context);
  await state.created[0].emit('progress', State.RUNNING, { size: model.size + 1 });
  assert.equal(state.hashed.length, 0);
  assert.equal(tasks.size, 0);
  assert.equal(files.size, 0);
  assert.match(state.ui.message, /大小/);
});

test('a device without the system download capability stays on the manual path', async () => {
  const { download, state, files } = fixture();
  state.supported = false;
  await download.start(context);
  assert.equal(state.created.length, 0);
  assert.equal(files.size, 0);
  assert.match(state.ui.message, /从本地文件导入/);
  assert.equal(state.ui.active, false);
});

test('returning from a frozen app reconciles a missed completion without another download', async () => {
  const { download, state, files } = fixture();
  await download.start(context);
  const [task] = state.created;
  task.listeners.delete('completed');
  await task.emit('completed', State.COMPLETED, model);
  assert.equal(files.has(destination), false);
  await download.restore(context);
  assert.equal(state.created.length, 1);
  assert.equal(state.ui.active, false);
  assert.deepEqual([...files], [[destination, model]]);
});

test('an expired task can only be recovered from a complete verified file', async () => {
  for (const file of [model, { size: 100 }]) {
    const { download, restart, files, tasks, state } = fixture();
    await download.start(context);
    tasks.clear();
    files.set(temporary, file);
    const next = restart();
    await next.download.restore(context);
    assert.equal(state.created.length, 1);
    assert.equal(files.has(marker), false);
    assert.equal(files.has(temporary), false);
    assert.equal(next.hasMangaModel(context.filesDir), file === model);
    assert.equal(state.hashed.length, file === model ? 1 : 0);
  }
});

test('transient system service errors preserve an active download, and a stale ID cannot remove another task', async () => {
  const { download, restart, files, state, agent, tasks } = fixture();
  await download.start(context);
  const [task] = state.created;
  const partial = { size: 123 };
  await task.emit('progress', State.RUNNING, partial);
  const next = restart();
  const show = agent.show;
  agent.show = async () => { throw missing(13400003); };
  await next.download.restore(context);
  assert.equal(state.ui.active, false);
  assert.equal(files.get(marker), task.tid);
  assert.equal(files.get(temporary), partial);
  agent.show = show;
  await next.download.start(context);
  assert.equal(state.created.length, 1);
  assert.equal(state.ui.active, true);
  await next.download.cancel();

  const unrelated = await agent.create(context, { ...task.config, saveas: '/private/files/another' });
  files.set(marker, unrelated.tid);
  files.set(unrelated.config.saveas, partial);
  await next.download.restore(context);
  assert.equal(tasks.get(unrelated.tid), unrelated);
  assert.equal(files.get(unrelated.config.saveas), partial);
  assert.equal(files.has(marker), false);
  assert.equal(state.ui.active, false);
});
