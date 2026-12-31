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
  ({ mangaDownload, hasMangaModel, importMangaModel, removeMangaModel, selectedMangaModel, selectMangaModel })
`));
const context = { filesDir: '/private/files' };
const name = 'HY-MT1.5-1.8B-Q4_K_M.gguf';
const destination = context.filesDir + '/' + name;
const temporary = destination + '.download';
const marker = temporary + '.id';
const preference = context.filesDir + '/manga-model-choice';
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
    readTextSync: path => files.get(path),
    openSync(path) {
      assert.equal(path, preference + '.tmp');
      return { fd: 18 };
    },
    writeSync(fd, data) {
      assert.equal(fd, 18);
      files.set(preference + '.tmp', data);
      return data.length;
    },
    closeSync(file) { assert.equal(file.fd, 18); },
    renameSync(from, to) {
      files.set(to, files.get(from));
      files.delete(from);
    },
    async open(path, flags) {
      assert.ok(path.endsWith('.gguf.download.id'));
      assert.equal(flags, 7);
      files.set(path, '');
      state.marker = path;
      return { fd: 17 };
    },
    async write(fd, data) {
      assert.equal(fd, 17);
      files.set(state.marker, data);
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
      assert.equal(files.get(this.config.saveas + '.id'), this.tid);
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
    Faults: { DISCONNECTED: 0, TIMEOUT: 16, PROTOCOL: 32, PARAM: 48, FSIO: 64, DNS: 80, TCP: 96, SSL: 112,
      REDIRECT: 128, LOW_SPEED: 144, OTHERS: 255 },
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
      return { ...task.config, tid: id, progress: task.progress, faults: task.faults };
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
  await download.start(context, 'hunyuan');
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
  assert.equal(hasMangaModel(context.filesDir, 'hunyuan'), false);
  await assert.rejects(removeMangaModel(context.filesDir, 'hunyuan'), /稍后再试/);
  gate.resolve();
  await tick();
  assert.equal(state.ui.active, false);
  assert.equal(state.ui.message, '');
  assert.equal(state.ui.modelId, 'hunyuan');
  assert.deepEqual(state.renamed, [[config.saveas, destination]]);
  assert.deepEqual([...files], [[destination, model]]);
  assert.equal(hasMangaModel(context.filesDir, 'hunyuan'), true);
  await removeMangaModel(context.filesDir, 'hunyuan');
  assert.equal(files.size, 0);
});

test('short files and incorrect SHA-256 never become usable models and allow retry', async () => {
  for (const file of [{ size: model.size - 1 }, { ...model, sha256: '0'.repeat(64) }]) {
    const { download, state, files, hasMangaModel } = fixture();
    await download.start(context, 'hunyuan');
    await state.created[0].emit('completed', State.COMPLETED, file);
    assert.equal(state.hashed.length, file.size === model.size ? 1 : 0);
    assert.equal(state.renamed.length, 0);
    assert.equal(hasMangaModel(context.filesDir, 'hunyuan'), false);
    assert.match(state.ui.message, /大小|校验/);
    assert.equal(files.size, 0);
    await download.start(context, 'hunyuan');
    assert.equal(state.created.length, 2);
    await download.cancel();
  }
});

test('cancel releases the active task, temporary files and model lock', async () => {
  const { download, state, files, tasks, importMangaModel, removeMangaModel } = fixture();
  await download.start(context, 'hunyuan');
  const [task] = state.created;
  await task.emit('progress', State.RUNNING, { size: 200 });
  await assert.rejects(importMangaModel(context, 'hunyuan'), /稍后再试/);
  await assert.rejects(removeMangaModel(context.filesDir, 'hunyuan'), /稍后再试/);
  const late = task.listeners.get('completed');
  await download.cancel();
  assert.equal(state.ui.active, false);
  assert.equal(tasks.size, 0);
  assert.deepEqual(state.removed, [task.tid]);
  assert.equal(files.size, 0);
  await download.start(context, 'hunyuan');
  assert.equal(state.created.length, 2);
  late({ ...task.progress, state: State.COMPLETED });
  await tick();
  assert.equal(tasks.size, 1);
  assert.equal(state.hashed.length, 0);
  await download.cancel();
  await removeMangaModel(context.filesDir, 'hunyuan');
});

test('each ModelScope redirect carries an explicit app user agent on Wi-Fi and mobile', async () => {
  for (const id of ['plamo', 'hunyuan']) {
    for (const wifiOnly of [true, false]) {
      const { download, state } = fixture();
      await download.start(context, id, wifiOnly);
      const { config } = state.created[0];
      assert.equal(config.headers['User-Agent'], 'E-Harmony (HarmonyOS)');
      assert.equal(config.redirect, true);
      assert.equal(config.metered, !wifiOnly);
      assert.equal(config.ends, undefined);
      await download.cancel();
    }
  }
});

test('HTTP errors survive task cleanup without leaking redirect URLs or contaminating retries', async () => {
  const { download, state, tasks, agent } = fixture();
  await download.start(context, 'hunyuan');
  const [task] = state.created;
  task.listeners.get('response')({ statusCode: 302 });
  task.listeners.get('response')({ statusCode: 403, reason: 'https://example.invalid/?token=secret' });
  task.listeners.get('faultOccur')(agent.Faults.PROTOCOL);
  await task.emit('failed', State.FAILED);
  assert.match(state.ui.message, /HTTP 403/);
  assert.doesNotMatch(state.ui.message, /secret/);
  assert.equal(tasks.size, 0);
  await download.start(context, 'plamo');
  const retry = state.created[1];
  retry.faults = agent.Faults.DISCONNECTED;
  await retry.emit('failed', State.FAILED);
  assert.match(state.ui.message, /断开/);
  assert.doesNotMatch(state.ui.message, /403/);
});

test('a failure while the app is away retains the system cause on restore', async () => {
  const { download, restart, state, agent, tasks } = fixture();
  await download.start(context, 'hunyuan');
  const [task] = state.created;
  const next = restart();
  task.faults = agent.Faults.DNS;
  await task.emit('failed', State.FAILED);
  await next.download.restore(context);
  assert.match(state.ui.message, /解析/);
  assert.equal(tasks.size, 0);
});

test('a failed transfer cleans up the partial download and leaves other files alone', async () => {
  const { download, state, files, tasks, removeMangaModel } = fixture();
  files.set('/private/files/other', { size: 42 });
  await download.start(context, 'hunyuan');
  await state.created[0].emit('failed', State.FAILED, { size: 1 });
  assert.match(state.ui.message, /失败/);
  assert.equal(tasks.size, 0);
  assert.equal(state.hashed.length, 0);
  assert.deepEqual([...files.keys()], ['/private/files/other']);
  await removeMangaModel(context.filesDir, 'hunyuan');
});

test('restarting the app reattaches to an existing task and handles completion while away', async () => {
  for (const finished of [false, true]) {
    const { download, restart, state, files } = fixture();
    await download.start(context, 'hunyuan');
    const [task] = state.created;
    await task.emit('progress', State.RUNNING, { size: 200 });
    const next = restart();
    if (finished) await task.emit('completed', State.COMPLETED, model);
    await next.download.restore(context);
    if (!finished) {
      await assert.rejects(next.removeMangaModel(context.filesDir, 'hunyuan'), /稍后再试/);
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
  await Promise.all([download.start(context, 'hunyuan'), download.start(context, 'hunyuan')]);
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
  await download.start(context, 'hunyuan', false);
  const config = state.created[1].config;
  assert.equal(config.network, agent.Network.ANY);
  assert.equal(config.metered, true);
  assert.equal(config.roaming, false);
  await download.cancel();
});

test('an explicitly approved waiting Wi-Fi task restarts once on ANY and does not grant mobile use next time', async () => {
  const { agent, download, state, files, tasks, restart } = fixture();
  await download.start(context, 'hunyuan');
  const [wifi] = state.created;
  await wifi.emit('progress', State.WAITING, { size: model.size / 4 });
  const next = restart();
  await next.download.restore(context);
  assert.equal(state.ui.waitingWifiTaskId, wifi.tid);
  assert.equal(state.ui.percent, 25);
  await next.download.allowMobileData(context, 'plamo', wifi.tid);
  await next.download.allowMobileData(context, 'hunyuan', 'unrelated');
  assert.deepEqual(state.removed, []);
  const late = wifi.listeners.get('completed');
  const confirm = () => next.download.allowMobileData(context, 'hunyuan', wifi.tid);
  await Promise.all([confirm(), confirm()]);
  late();
  await tick();
  assert.deepEqual(state.removed, [wifi.tid]);
  assert.equal(tasks.size, 1);
  assert.equal(state.created.length, 2);
  const mobile = state.created[1];
  assert.equal(mobile.config.network, agent.Network.ANY);
  assert.equal(mobile.config.metered, true);
  assert.equal(mobile.config.roaming, false);
  assert.equal(mobile.config.url, wifi.config.url);
  assert.equal(state.ui.percent, 0);
  assert.equal(files.get(marker), mobile.tid);
  assert.equal(files.get(temporary).size, 0);
  await mobile.emit('wait', State.WAITING);
  assert.equal(state.ui.waitingWifiTaskId, '');
  await next.download.allowMobileData(context, 'hunyuan', mobile.tid);
  assert.equal(state.created.length, 2);
  await mobile.emit('completed', State.COMPLETED, model);
  assert.equal(files.get(destination), model);
  await next.download.start(context, 'plamo');
  assert.equal(state.created[2].config.network, agent.Network.WIFI);
  assert.equal(state.created[2].config.metered, false);
  await next.download.cancel();
});

test('consent expires when Wi-Fi resumes, even during an asynchronous task check', async () => {
  const { download, state, agent } = fixture();
  await download.start(context, 'hunyuan');
  const [task] = state.created;
  await task.emit('wait', State.WAITING);
  const snapshot = await agent.show(task.tid);
  const gate = Promise.withResolvers();
  agent.show = () => gate.promise;
  const pending = download.allowMobileData(context, 'hunyuan', task.tid);
  await task.emit('progress', State.RUNNING, { size: 80 });
  gate.resolve(snapshot);
  await pending;
  assert.deepEqual(state.removed, []);
  assert.equal(state.created.length, 1);
  assert.equal(state.ui.waitingWifiTaskId, '');
  await download.cancel();
});

test('a failed Wi-Fi task removal keeps its marker and never launches a second writer', async () => {
  const { download, state, agent, files } = fixture();
  await download.start(context, 'hunyuan');
  const [task] = state.created;
  await task.emit('wait', State.WAITING, { size: 123 });
  agent.remove = async () => { throw missing(13400003); };
  await download.allowMobileData(context, 'hunyuan', task.tid);
  assert.equal(files.get(marker), task.tid);
  assert.equal(files.get(temporary).size, 123);
  assert.match(state.ui.message, /未能切换/);
  await download.start(context, 'plamo');
  assert.equal(state.created.length, 1);
  assert.equal(state.ui.waitingWifiTaskId, task.tid);
});

test('insufficient space and an already installed model avoid network requests, oversized transfers stop early', async () => {
  const { download, state, files, tasks } = fixture();
  state.free = model.size - 1;
  await download.start(context, 'hunyuan');
  assert.match(state.ui.message, /空间/);
  state.free = model.size * 2;
  files.set(destination, model);
  await download.start(context, 'hunyuan');
  assert.equal(state.created.length, 0);
  assert.equal(files.get(destination), model);
  files.delete(destination);
  await download.start(context, 'hunyuan');
  await state.created[0].emit('progress', State.RUNNING, { size: model.size + 1 });
  assert.equal(state.hashed.length, 0);
  assert.equal(tasks.size, 0);
  assert.equal(files.size, 0);
  assert.match(state.ui.message, /大小/);
});

test('a device without the system download capability stays on the manual path', async () => {
  const { download, state, files } = fixture();
  state.supported = false;
  await download.start(context, 'hunyuan');
  assert.equal(state.created.length, 0);
  assert.equal(files.size, 0);
  assert.match(state.ui.message, /从本地文件导入/);
  assert.equal(state.ui.active, false);
});

test('returning from a frozen app reconciles a missed completion without another download', async () => {
  const { download, state, files } = fixture();
  await download.start(context, 'hunyuan');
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
    await download.start(context, 'hunyuan');
    tasks.clear();
    files.set(temporary, file);
    const next = restart();
    await next.download.restore(context);
    assert.equal(state.created.length, 1);
    assert.equal(files.has(marker), false);
    assert.equal(files.has(temporary), false);
    assert.equal(next.hasMangaModel(context.filesDir, 'hunyuan'), file === model);
    assert.equal(state.hashed.length, file === model ? 1 : 0);
  }
});

test('transient system service errors preserve an active download, and a stale ID cannot remove another task', async () => {
  const { download, restart, files, state, agent, tasks } = fixture();
  await download.start(context, 'hunyuan');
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
  await next.download.start(context, 'hunyuan');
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

const plamo = {
  id: 'plamo', name: 'plamo-3-translate-0.8b-Q4_K_M.gguf',
  prefix: 'pfnet/plamo-3-translate-0.8b-gguf/resolve/2782725b7f5b4deb44423be804521e9593ad5b01/',
  file: { size: 573126848, sha256: '70891ec70dc7ab4205745a38307867c2881b99239f20327927633abfe4bc9ec6' }
};

test('PLaMo pins its own source, size, digest, progress and task when restarted', async () => {
  const { id, name, prefix, file } = plamo;
  const { download, restart, state, files } = fixture();
  const target = context.filesDir + '/' + name;
  state.free = file.size - 1;
  await download.start(context, id);
  assert.match(state.ui.message, /空间/);
  state.free = file.size;
  await download.start(context, id);
  const [task] = state.created;
  assert.equal(task.config.url, 'https://modelscope.cn/models/' + prefix + name);
  assert.equal(task.config.saveas, target + '.download');
  assert.equal(state.ui.modelId, id);
  await task.emit('progress', State.RUNNING, { size: file.size / 2 });
  assert.equal(state.ui.percent, 50);
  state.free = model.size * 2;
  const next = restart();
  // Picking a different model cannot start a second transfer while one is running.
  await next.download.start(context, 'hunyuan');
  assert.equal(state.created.length, 1);
  assert.equal(state.ui.modelId, id);
  assert.equal(state.ui.percent, 50);
  await task.emit('completed', State.COMPLETED, file);
  assert.equal(next.selectedMangaModel(context.filesDir), id);
  assert.deepEqual([...files], [[target, file]]);
  assert.equal(state.ui.active, false);
});

test('the first downloaded model becomes available only after verification', async () => {
  const { download, files, state, restart, selectedMangaModel } = fixture();
  const { id, file } = plamo;
  await download.start(context, id);
  const gate = Promise.withResolvers();
  state.pending = gate.promise;
  await state.created[0].emit('completed', State.COMPLETED, file);
  assert.equal(selectedMangaModel(context.filesDir), '');
  gate.resolve();
  await tick();
  assert.equal(restart().selectedMangaModel(context.filesDir), id);
  assert.equal(files.has(preference), false);
});

test('choosing the other installed model during verification survives download completion', async () => {
  const hunyuan = { id: 'hunyuan', name, file: model };
  for (const [installed, incoming] of [[hunyuan, plamo], [plamo, hunyuan]]) {
    const { download, files, state, restart, selectMangaModel } = fixture();
    files.set(context.filesDir + '/' + installed.name, installed.file);
    await download.start(context, incoming.id);
    await download.start(context, incoming.id);
    assert.equal(state.created.length, 1);
    const gate = Promise.withResolvers();
    state.pending = gate.promise;
    await state.created[0].emit('completed', State.COMPLETED, incoming.file);
    await selectMangaModel(context.filesDir, installed.id);
    gate.resolve();
    await tick();
    assert.equal(state.ui.active, false);
    assert.equal(restart().selectedMangaModel(context.filesDir), installed.id);
    assert.equal(files.get(destination), model);
    assert.equal(files.get(context.filesDir + '/' + plamo.name), plamo.file);
  }
});
