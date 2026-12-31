import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const code = name => fs.readFileSync(new URL('../entry/src/main/ets/' + name + '.ets', import.meta.url), 'utf8');
const fine = name => code('reader/translation/' + name);
const compile = (source, result) => new vm.Script(stripTypeScriptTypes(
  source.replace(/^import [^;]+;/gm, '').replace(/^export /gm, '') + '\n;({' + result + '})'));
const source = ['FineNotice', 'FinePlan', 'FineText', 'FineSource', 'FineReplies', 'FineApi', 'FineHosted', 'FineReferences', 'FineLettering', 'FineJobs'].map(fine).join('\n');
const script = compile(source, 'fineJobs, fineKeyId, fineBackground, fineRecord, fineCreating');
const { fineImageGroups, fineNeedsFiles } = compile(fine('FineFiles'), 'fineImageGroups, fineNeedsFiles').runInNewContext();
const linkFor = id => 'https://files-cdn.x.ai/sampletoken/' + id + '.jpg';
const key = 'xai-mock-original';
const thumbFor = i => 'data:image/jpeg;base64,' + Buffer.from('thumb' + i).toString('base64');
const pathFor = (i, gid = 7) => '/download/' + gid + '-' + i + '.jpg';
const urlFor = i => 'data:image/jpeg;base64,' + Buffer.from([255,216,255,i,255,217]).toString('base64');
const page = index => ({ index, regions: [{ x: 0.65, y: 0.05, width: 0.25, height: 0.35, text: '译文' + index }] });
const outputPage = index => ({ index, complete: true,
  regions: [{ left: 650, top: 50, right: 900, bottom: 400, text: '译文' + index }] });
const raw = (text, tokens = 40, usd = 0.0000140899) => ({ text, refusal: false, error: '', tokens, usd });
const done = (...indices) => raw(JSON.stringify({ status: 'inline', reason: 'none', pages: indices.map(outputPage) }),
  100, 0.0000123456);
const malformed = () => raw('不是 JSON');
const lost = () => Object.assign(new Error('response lost'), { name: 'FineSubmissionUncertain' });

// Exercise the real image planner, Responses request, decoder and on-disk queue.
// Mock downloaded files and Batch API transport. Results are keyed by 1-based
// submission order to let tests prepare independent out-of-order cloud replies.
function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'eh-fine-jobs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const receipts = join(dir, 'grok-batch-translations');
  const state = { key, creates: [], posts: [], polls: [], reads: [], lookups: [], cancels: [],
    renders: [], layers: new Set(), keyReads: 0,
    uploads: [], deletes: [], finds: [],
    plans: [], prepared: [], thumbnails: [], hosted: [], published: [], removed: [], weights: [], results: new Map(), expiry: Date.now() + 3600000 };
  const forbidden = [];
  t.after(() => assert.deepEqual(forbidden, [], 'no credentials, paths, unapproved material or duplicate uploads'));
  const check = (apiKey, batchId, read = false) => {
    if ((apiKey !== key && !(read && state.allowedReader === apiKey)) ||
      !state.creates.some(c => c.batchId === batchId)) forbidden.push('invalid key or batch');
  };
  const accepted = id => state.posts.filter(p => p.batchId === id && p.accepted);
  const host = { cache: dir, ids: record => state.ids ?? Array.from({ length: record.pages }, (_, i) => 'id' + i),
    path: (record, i) => pathFor(i, record.gid) };
  const saved = id => JSON.parse(fs.readFileSync(join(receipts, id + '.json'), 'utf8'));
  const fileIo = {
    OpenMode: { READ_ONLY: fs.constants.O_RDONLY, WRITE_ONLY: fs.constants.O_WRONLY,
      CREATE: fs.constants.O_CREAT, TRUNC: fs.constants.O_TRUNC, NOFOLLOW: fs.constants.O_NOFOLLOW },
    accessSync: fs.existsSync, mkdirSync: fs.mkdirSync, listFileSync: fs.readdirSync,
    lstat: async path => path.startsWith(dir + '/') ? fs.lstatSync(path) :
      ({ isFile: () => !state.missing, size: state.sizes?.get(path) ?? state.bytes ?? 119000, mtime: state.changed ? 2 : 1 }),
    open: async (path,mode) => ({fd:fs.openSync(path,mode)}),
    close: async file => fs.closeSync(file.fd),
    fsync: async fd => fs.fsyncSync(fd),
    write: async (fd, bytes, opts) => fs.writeSync(fd, new Uint8Array(bytes), 0, opts.length),
    readText: async path => fs.readFileSync(path,'utf8'),
    statSync: fs.statSync, readTextSync: path => fs.readFileSync(path, 'utf8'),
    openSync: (path, mode) => ({ fd: fs.openSync(path, mode) }), closeSync: fs.closeSync,
    readSync: (fd, b) => fs.readSync(fd, new Uint8Array(b)),
    writeSync: (fd, b) => fs.writeSync(fd, new Uint8Array(b)),
    fsyncSync: fs.fsyncSync, unlinkSync: fs.unlinkSync, renameSync: fs.renameSync
  };
  const bindings = {
    fileIo,
    util: {
      generateRandomUUID: randomUUID,
      TextEncoder: class { encodeInto(s) { return new TextEncoder().encode(s); } },
      Base64Helper: class { encodeToString(bytes) { return Buffer.from(bytes).toString('base64'); } }
    },
    cryptoFramework: {
      createMd(algorithm) {
        const hash = createHash(algorithm);
        return { update: ({ data }) => hash.update(data), digest: () => ({ data: hash.digest() }) };
      }
    },
    AppStorage: { get() {}, setOrCreate() {} },
    readFineKey: async () => { state.keyReads++; return state.key; },
    hasFineLayer: async (root,id,index) => root === dir && state.layers.has(id + '/' + index),
    renderFineLayer: async (page, uri, root, rows, language, active) => {
      const [id,,index] = page.split('/');
      const job = saved(id);
      if (!active() || root !== dir || !rows.length || job.state !== 'active' ||
          job.pending.length || job.completed !== job.record.pages || job.record.language !== language ||
          uri !== 'file://' + pathFor(index,job.record.gid)) forbidden.push('bad local render');
      state.renders.push(Number(index));
      await state.renderHook?.(Number(index),id);
      return new ArrayBuffer(8);
    },
    writeFineLayer: async (root,id,index,png,active) => {
      if (state.diskFull === index || !active()) throw new Error('not written');
      if (root !== dir || png.byteLength !== 8) forbidden.push('bad write');
      state.layers.add(id + '/' + index);
      state.written?.(index,id);
    },
    removeFineLayers: (root,id) => {
      assert.equal(root,dir);
      for (const path of state.layers) if (path.startsWith(id+'/')) state.layers.delete(path);
    },
    validFineImageUrl: url => url.startsWith('https://files-cdn.x.ai/sampletoken/'),
    validFineModel: id => /^grok-4[.][0-9]+$/.test(id),
    fineNeedsFiles,
    finePageWeight: async (path, index) => {
      state.weights.push(index);
      return state.weight ?? 3220;
    },
    fineThumbnail: async (path, index) => {
      state.thumbnails.push(index);
      state.thumbHook?.(index);
      return {url:thumbFor(index),weight:state.weight ?? 3220,previewWeight:state.previewWeight ?? 840};
    },
    fineOriginal: async (path, index, bytes, active) => {
      assert.ok(active());
      if (state.failImageAt === index) throw new Error('读取图片失败');
      state.imageHook?.(index);
      return { data: new Uint8Array([index, 10, 20]), mime:'image/jpeg' };
    },
    uploadFineImage: async (apiKey, name, mime, data, progress) => {
      const index = new Uint8Array(data)[0];
      if (apiKey !== key || !saved(state.id).allowFiles || !/^[a-f0-9-]+[.]jpg$/.test(name)) forbidden.push('unauthorized hosting');
      progress(1,2);
      if (state.uploadFail === index) throw Error('断网');
      const id = 'file_image_' + state.hosted.length;
      const expiresAt = Date.now() + 172800000;
      state.hosted.push({id, index, expiresAt, data});
      return {id, expiresAt};
    },
    publishFineImage: async (apiKey,id) => {
      const receipt = saved(state.id);
      const index = receipt.sheets.findIndex(page => page.asset?.id === id);
      const asset = state.hosted.find(item=>item.id===id);
      if (apiKey !== key || !receipt.allowFiles || !asset || asset.index !== index) forbidden.push('missing private receipt');
      state.published.push(index);
      if (state.publishHook) await state.publishHook(index, id);
      return {url: linkFor(id), expiresAt:asset.expiresAt};
    },
    removeFineImage: async (apiKey,id) => {
      if (apiKey !== key || !state.hosted.some(item=>item.id===id)) forbidden.push('wrong image id');
      state.removed.push(id);
      if (state.denyRemove) throw Error('删除失败');
    },
    fineImageGroups: (indices, paths, sizes, weights, limit, context) => {
      state.plans.push(structuredClone({ indices, paths, sizes }));
      return fineImageGroups(indices, paths, sizes, weights, limit, context);
    },
    fineImageInputs: async (paths, indices, active, report) => {
      state.prepared.push(structuredClone({ paths, indices }));
      for (let i = 0; i < indices.length; i++) {
        if (!active()) throw new Error('已停止读取精翻图片');
        report(i + 1, indices.length);
        state.imageHook?.(indices[i]);
        if (state.failImageAt === indices[i]) throw new Error('读取图片失败');
      }
      if (!active()) throw new Error('已停止读取精翻图片');
      return indices.map(urlFor);
    },
    uploadBatchFile: async (apiKey, requestId, responses, progress) => {
      if (apiKey !== key || /private|xai-mock|\/download\//.test(responses)) forbidden.push('unsafe JSONL');
      if (state.uploadError) throw state.uploadError;
      progress(50, 100);
      progress(100, 100);
      const fileId = 'file_' + state.uploads.length;
      state.uploads.push({fileId, requestId, responses});
      return fileId;
    },
    createFileBatch: async (apiKey, name, fileId) => {
      const receipt = saved(state.id);
      const file = state.uploads.find(row => row.fileId === fileId);
      if (receipt.batchId || !receipt.fileBatch?.creating || receipt.fileBatch?.name !== name ||
        receipt.fileBatch?.requestId !== file.requestId || receipt.pending[0]?.requestId !== file.requestId ||
        receipt.fileBatch?.fileId !== fileId) forbidden.push('uncommitted file batch');
      if (state.fileCreateError) throw state.fileCreateError;
      const id = await bindings.batchCreate(apiKey, name);
      state.creates.at(-1).fileId = fileId;
      await recordRequest(apiKey, id, file.requestId, file.responses, true);
      if (state.loseFileReceipt) throw lost();
      return id;
    },
    findFileBatch: async (apiKey, name, fileId) => {
      if (apiKey !== key) forbidden.push('wrong key');
      state.finds.push(fileId);
      if (state.hidden) return '';
      return state.creates.find(row => row.name === name && row.fileId === fileId)?.batchId ?? '';
    },
    deleteBatchFile: async (apiKey, fileId) => {
      if (apiKey !== key || !state.uploads.some(row => row.fileId === fileId)) forbidden.push('invalid file');
      state.deletes.push(fileId);
      if (state.deleteError) throw state.deleteError;
    },
    batchCreate: async (apiKey, name) => {
      const batchId = 'batch_' + (state.creates.length + 1);
      if (apiKey !== key || /书名|原题|token-|private|xai-mock/.test(name)) forbidden.push('unexpected batch name or key');
      state.creates.push({ name, batchId });
      if (state.createError) throw state.createError;
      state.onCreate?.();
      return batchId;
    },
    batchAdd: async (apiKey, batchId, requestId, responses, ...extra) => {
      if (extra.length || state.creates.some(c => c.batchId === batchId && c.fileId)) forbidden.push('add to sealed batch');
      await recordRequest(apiKey, batchId, requestId, responses, false);
    },
    recordRequest: async (apiKey, batchId, requestId, responses, fromFile) => {
      check(apiKey, batchId);
      const request = JSON.parse(responses);
      const items = request.input[0].content;
      const context = items[0].text.split('\n').slice(1).join('\n');
      const { indices } = JSON.parse(context);
      const images = items.filter((item,i) => item.type === 'input_image' && items[i-1].text.startsWith('index='))
        .map(item => item.image_url);
      const refs = items.filter((item,i) => item.type === 'input_image' && items[i-1].text.startsWith('参考页'))
        .map(item => item.image_url);
      const guide = items.find(item => item.text?.startsWith('全书翻译设定'))?.text.split('\n')[1];
      const receipt = saved(state.id);
      const intent = receipt.pending.find(b => b.requestId === requestId);
      const hosted = receipt.route === 'files';
      const expected = indices.map(i => hosted ? linkFor(receipt.sheets[i].asset.id) : urlFor(i));
      if (typeof requestId !== 'string' || (!fromFile && receipt.batchId !== batchId) ||
        !intent || intent.session !== '' || JSON.stringify(intent.indices) !== JSON.stringify(indices) ||
        /data:image|file:\/\/|\/download\/|xai-mock/.test(context) || request.store !== false ||
        JSON.stringify(images) !== JSON.stringify(expected) ||
        (!hosted && JSON.stringify(indices) !== JSON.stringify(state.prepared.at(-1).indices)) ||
        state.posts.some(p => p.accepted && p.requestId === requestId)) forbidden.push('unexpected submission');
      const number = state.posts.length + 1;
      state.posts.push({ number, apiKey, batchId, context, indices, requestId, guide, refs, instructions:request.instructions, model: request.model, images, intent,
        accepted: !state.reject || state.reject.name === 'FineSubmissionUncertain' });
      if (state.reject) throw state.reject;
      if (state.maxAdd && indices.length > state.maxAdd) {
        state.posts.at(-1).accepted = false;
        throw oversized();
      }
    },
    batchContains: async (apiKey, batchId, requestId) => {
      check(apiKey, batchId, true);
      state.lookups.push({ batchId, requestId });
      return !state.hidden && accepted(batchId).some(p => p.requestId === requestId);
    },
    batchStatus: async (apiKey, batchId) => {
      check(apiKey, batchId, true);
      state.polls.push(batchId);
      if (state.statusError) throw state.statusError;
      if (state.statusHook) return state.statusHook(batchId);
      const batch = accepted(batchId);
      const waiting = batch.filter(p => !state.results.has(p.number)).length;
      const cancelled = state.cancelled ? waiting : 0;
      return { total: batch.length, pending: waiting - cancelled, cancelled, expiresAt: state.expiry };
    },
    batchResults: async (apiKey, batchId, wanted) => {
      check(apiKey, batchId, true);
      state.reads.push({ batchId, wanted: Array.from(wanted) });
      if (state.readError) throw state.readError;
      const answers = accepted(batchId).reverse().filter(p => wanted.includes(p.requestId) && state.results.has(p.number))
        .map(p => ({ ...state.results.get(p.number), requestId: p.requestId }));
      return state.changeAnswers ? state.changeAnswers(answers) : answers;
    },
    batchCancel: async (apiKey, batchId) => {
      check(apiKey, batchId);
      state.cancels.push(batchId);
      if (state.cancelError) throw state.cancelError;
    }
  };
  const recordRequest = bindings.recordRequest;

  // Reopening constructs a new VM. The only state shared by queue instances is
  // the real on-disk data. Virtual timers advance a single worker cycle at a time.
  function open() {
    const timers = new Map();
    let serial = 0;
    const { fineJobs: jobs, fineKeyId, fineRecord, fineBackground, fineCreating } = script.runInNewContext({ ...bindings, FINE_LINK_LIMIT: state.linkLimit ?? 1000,
      setTimeout(fn) { timers.set(++serial, fn); return serial; }, clearTimeout(id) { timers.delete(id); }
    });
    jobs.load(dir);
    async function create(pages, gid = 7, base, site = 'e', model, onlyReuse, allowFiles = true, context) {
      const detail = { gid, pages, token: 'token-' + gid, title: '书名', titleJpn: '原题', language: 'Japanese',
        uploader: 'private uploader', apiKey: 'private credential', detailUrl: 'private URL',
        tagGroups: [{ name: 'Artist:', tags: ['画家'] }, { name: 'other', tags: ['private tag'] }] };
      jobs.create(fineRecord(detail, site), fineBackground(detail), await fineKeyId(key), base?.record.gid ?? gid, base, model, onlyReuse, allowFiles, context);
      state.id = jobs.list()[0].id;
      return jobs.list()[0];
    }
    async function until(predicate) {
      for (let i = 0; i < 180; i++) {
        await new Promise(resolve => setImmediate(resolve));
        if (predicate()) return;
        if (!timers.size) break;
        const [id, tick] = timers.entries().next().value;
        timers.delete(id);
        tick();
      }
      assert.fail('Queue stopped unexpectedly: ' + JSON.stringify(jobs.list().map(j => [j.state, j.phase, j.error])));
    }
    return { jobs, create, until, fineCreating, attach: () => jobs.attach(host), hide: () => jobs.hide(host),
      detach: () => jobs.detach(host), timers };
  }
  function replaceReceipt(id, fields) {
    const entry = { ...saved(id), ...fields };
    fs.writeFileSync(join(receipts, id + '.json'), JSON.stringify(entry));
  }
  return { state, saved, open, fileIo, receipts, replaceReceipt };
}

test('model replies survive restart, refusals and explicit retries without embedding raw text in the job', async t => {
  const { state, saved, open, receipts } = fixture(t);
  const q = open();
  const job = await q.create(2);
  const refusal = '  无法翻译🌙\r\n\u0000\\u001f 原文保持不变  ';
  state.results.set(1, { ...raw(refusal), refusal: true });
  q.attach();
  await q.until(() => job.state === 'failed');
  q.detach();
  assert.equal(saved(job.id).replies[0].kind, 'refusal');
  assert.ok(!JSON.stringify(saved(job.id)).includes('原文保持不变'));
  const next = open();
  const record = next.jobs.list()[0];
  assert.equal(await next.jobs.readReply(job.id, record.replies[0]), refusal);
  const answer = done(0, 1);
  state.results.set(2, answer);
  next.attach();
  next.jobs.resume(job.id);
  await next.until(() => record.state === 'done');
  assert.deepEqual(state.posts.map(p => p.batchId), ['batch_1','batch_2']);
  assert.equal(saved(job.id).replies.filter(r => r.kind !== 'overview').length, 2);
  assert.equal(await next.jobs.readReply(job.id, record.replies[0]), answer.text);
  assert.equal(await next.jobs.readReply(job.id, record.replies[1]), refusal);
  assert.notEqual(record.replies[0].requestId, record.replies[1].requestId);
  await assert.rejects(next.jobs.readReply(job.id, { kind: 'refusal', requestId: '../unrelated' }));
  next.detach();
  fs.writeFileSync(join(receipts, 'unrelated.reply'), 'leave alone');
  const other = await next.create(1,8);
  fs.writeFileSync(join(receipts, other.id + '.other.refusal.reply'), 'leave alone');
  next.jobs.remove(job.id);
  assert.ok(!fs.readdirSync(receipts).some(name => name.startsWith(job.id)));
  assert.equal(fs.readFileSync(join(receipts, other.id + '.other.refusal.reply'), 'utf8'), 'leave alone');
  assert.equal(fs.readFileSync(join(receipts, 'unrelated.reply'), 'utf8'), 'leave alone');
  await assert.rejects(next.jobs.readReply(job.id, record.replies[0]));
});

test('rereading malformed model text never issues an add or duplicates reply files', async t => {
  const { state, saved, open, receipts } = fixture(t);
  const q = open();
  const job = await q.create(1);
  const text = '非标准 JSON🌕'.repeat(50000);
  state.results.set(1, raw(text));
  q.attach();
  await q.until(() => job.state === 'failed');
  assert.equal(saved(job.id).pending[0].session, 'batch_1');
  assert.equal(await q.jobs.readReply(job.id, job.replies[0]), text);
  q.jobs.resume(job.id);
  await q.until(() => job.state === 'failed');
  assert.equal(saved(job.id).replies.filter(r => r.kind !== 'overview').length, 1);
  assert.equal(await q.jobs.readReply(job.id, job.replies[0]), text);
  assert.equal(state.posts.length, 1);
  const file = fs.readdirSync(receipts).find(f => f.endsWith('.output_text.reply'));
  fs.writeFileSync(join(receipts, file), 'broken');
  await assert.rejects(q.jobs.readReply(job.id, job.replies[0]), /损坏/);
});

test('incomplete local reply writes retain the paid receipt until a successful reread', async t => {
  const { state, saved, open, fileIo, receipts } = fixture(t);
  const q = open();
  const job = await q.create(1);
  state.results.set(1, done(0));
  const write = fileIo.write;
  fileIo.write = async (...args) => state.posts.length ? 1 : write(...args);
  q.attach();
  await q.until(() => job.state === 'failed');
  assert.match(job.error, /原始回复保存失败/);
  assert.equal(saved(job.id).pending[0].session, 'batch_1');
  assert.deepEqual(fs.readdirSync(receipts).filter(f => !f.endsWith('.overview.reply')), [job.id + '.json']);
  fileIo.write = write;
  q.jobs.resume(job.id);
  await q.until(() => job.state === 'done');
  assert.equal(await q.jobs.readReply(job.id, job.replies[0]), done(0).text);
  assert.equal(state.posts.length, 1);
});

test('a single batch can collect without a local download but waits for the original before lettering', async t => {
  const { state, saved, open } = fixture(t);
  const first = open();
  const job = await first.create(8);
  const indices = Array.from({ length: 8 }, (_, i) => i);
  assert.equal(job.provider, 'grok-batch');
  assert.equal(job.model, 'grok-4.7');
  assert.equal(first.fineCreating(job), true);
  first.attach();
  await first.until(() => state.posts.length > 0);
  first.detach();
  assert.equal(first.fineCreating(job), false);
  assert.equal(state.posts.length, 1);
  assert.deepEqual(state.plans[0], {
    indices, paths: indices.map(i => pathFor(i)), sizes: indices.map(() => 119000)
  });
  const post = state.posts[0];
  assert.equal(post.model, 'grok-4.7');
  assert.equal(post.apiKey, key);
  assert.deepEqual(post.images, indices.map(urlFor));
  assert.deepEqual(post.indices, indices);
  assert.deepEqual(post.intent, { indices, requestId: post.requestId, session: '' });
  assert.deepEqual(JSON.parse(post.context), {
    gallery: { title: '书名', originalTitle: '原题', language: 'Japanese', pages: 8, tags: { artist: ['画家'] } },
    indices
  });
  assert.doesNotMatch(post.context, /private|xai-mock|token-7|https:|file-/);
  const receipt = saved(job.id);
  assert.doesNotMatch(JSON.stringify(receipt), /xai-mock|\/download\/|data:image|base64|input_image/);
  assert.equal(receipt.batchId, 'batch_1');
  assert.equal(receipt.pending[0].session, 'batch_1');
  state.results.set(1, done(...indices.slice().reverse()));
  state.missing = true;
  const last = open();
  const resumed = last.jobs.list()[0];
  last.attach();
  await last.until(() => resumed.state === 'failed');
  assert.equal(resumed.completed,8);
  assert.equal(resumed.lettered,0);
  assert.equal(last.jobs.latest('e', 7, 'token-7'),undefined);
  state.key = '';
  state.missing = false;
  state.changed = true;
  state.ids = ['unrelated'];
  const reads = state.keyReads;
  last.jobs.resume(job.id);
  await last.until(() => resumed.state === 'failed');
  assert.match(resumed.error,/原图不符/);
  state.ids = undefined;
  last.jobs.resume(job.id);
  await last.until(() => resumed.state === 'done');
  assert.equal(state.keyReads,reads);
  assert.equal(resumed.lettered,8);
  const final = saved(job.id);
  assert.deepEqual(final.sheets.map(s => s.regions), indices.map(i => page(i).regions));
  assert.ok(final.sheets.every(s => s.done));
  assert.equal(final.tokens, 100);
  assert.equal(final.usd, 0.0000123456);
  assert.equal(state.creates.length, 1);
  assert.equal(state.posts.length, 1);
  assert.equal(state.prepared.length, 1);
  assert.equal(last.jobs.latest('e', 7, 'token-7'), resumed);
  assert.equal(last.timers.size, 0);
});

test('a process exit between publishing PNG and updating the journal resumes from the PNG without a key', async t => {
  const {state,open,saved}=fixture(t);
  const q=open();
  const job=await q.create(4);
  state.results.set(1,done(0,1,2,3));
  state.written=i=>{ if (i===1) q.detach(); };
  q.attach();
  await q.until(()=>state.layers.size===2);
  assert.equal(job.completed,4);
  assert.equal(saved(job.id).lettered,1);
  assert.equal(job.state,'active');
  assert.equal(q.fineCreating(job),false);
  assert.equal(q.jobs.latest('e',7,'token-7'),undefined);
  assert.deepEqual(state.renders,[0,1]);
  const reads=state.keyReads, polls=state.polls.length;
  state.key='';
  state.written=undefined;
  const next=open();
  next.attach();
  await next.until(()=>saved(job.id).state==='done');
  assert.equal(next.jobs.latest('e',7,'token-7').lettered,4);
  assert.deepEqual(state.renders,[0,1,2,3]);
  assert.equal(state.layers.size,4);
  assert.equal(state.posts.length,1);
  assert.equal(state.keyReads,reads);
  assert.equal(state.polls.length,polls);
  assert.equal(saved(job.id).tokens,100);
  next.jobs.remove(job.id);
  assert.equal(state.layers.size,0);
});

test('disk full preserves receipts, revalidates earlier checkpoints and retries only missing layers',async t=>{
  const {state,open,saved}=fixture(t);
  const q=open();
  const job=await q.create(5);
  state.results.set(1,raw(JSON.stringify({status:'inline',reason:'none',
    pages:[outputPage(0),outputPage(1),{index:2,complete:true,regions:[]},outputPage(3),outputPage(4)]})));
  state.diskFull=3;
  q.attach();
  await q.until(()=>job.state==='failed');
  assert.match(job.error,/第 4 页.*存储/);
  assert.equal(job.lettered,3);
  assert.equal(saved(job.id).completed,5);
  assert.equal(q.jobs.canResubmit(job),false);
  assert.equal(state.layers.size,2);
  q.detach();
  state.layers.delete(job.id+'/0');
  state.key='';
  state.diskFull=undefined;
  const next=open();
  next.attach();
  next.jobs.resume(job.id);
  await next.until(()=>saved(job.id).state==='done');
  assert.equal(saved(job.id).lettered,5);
  assert.deepEqual(state.renders,[0,1,3,0,3,4]);
  assert.equal(state.layers.size,4);
  assert.equal(state.posts.length,1);
});

test('a paused local task stays paused over restart, hidden windows finish without another cloud poll',async t=>{
  const {state,open,saved}=fixture(t);
  const q=open();
  const job=await q.create(3);
  state.results.set(1,done(0,1,2));
  state.renderHook=i=>{if(i===1)q.jobs.pause(job.id);};
  q.attach();
  await q.until(()=>job.state==='paused');
  assert.equal(state.layers.size,1);
  q.detach();
  state.key='';
  const next=open();
  next.attach();
  assert.equal(next.timers.size,0);
  assert.equal(next.jobs.list()[0].state,'paused');
  const polls=state.polls.length;
  state.renderHook=()=>next.hide();
  next.jobs.resume(job.id);
  await next.until(()=>saved(job.id).state==='done');
  assert.equal(state.layers.size,3);
  assert.deepEqual(state.renders,[0,1,1,2]);
  assert.equal(state.polls.length,polls);
});

test('stop during local drawing releases layers, preserves cloud use and never cancels an already finished batch',async t=>{
  const {state,open,saved}=fixture(t);
  const q=open();
  const job=await q.create(3);
  state.results.set(1,done(0,1,2));
  state.renderHook=i=>{if(i===1){state.key='';q.jobs.stop(job.id);throw Error('stopped');}};
  q.attach();
  await q.until(()=>saved(job.id).state==='cancelled');
  assert.equal(state.layers.size,0);
  assert.deepEqual(state.renders,[0,1]);
  assert.equal(job.error,'');
  assert.equal(job.tokens,100);
  assert.equal(state.cancels.length,0);
  assert.equal(q.jobs.latest('e',7,'token-7'),undefined);
});

test('immediate pause and resume cannot commit a stale render over the resumed page',async t=>{
  const {state,open}=fixture(t);
  const q=open();
  const job=await q.create(2);
  state.results.set(1,done(0,1));
  state.renderHook=()=>{
    state.renderHook=undefined;
    q.jobs.pause(job.id);
    q.jobs.resume(job.id);
  };
  q.attach();
  await q.until(()=>job.state==='done');
  assert.deepEqual(state.renders,[0,0,1]);
  assert.equal(state.layers.size,2);
  assert.equal(state.posts.length,1);
});

test('a receipt from a previous version is neither exposed as ready nor submitted again',async t=>{
  const {state,open,saved,replaceReceipt}=fixture(t);
  const q=open();
  const job=await q.create(1);
  replaceReceipt(job.id,{lettered:undefined});
  const next=open();
  next.attach();
  assert.equal(next.jobs.list().length,0);
  assert.equal(state.posts.length,0);
  assert.equal(saved(job.id).id,job.id);
});

test('only approved gallery metadata and original page indices accompany the image inputs', async t => {
  const { state, open, saved } = fixture(t);
  const q = open();
  const job = await q.create(1);
  job.background = JSON.stringify({ title: '书名', originalTitle: '原题', language: 'Japanese', pages: 100,
    tags: { artist: ['画家'], group: ['社团'], character: ['主角'], parody: ['作品'], other: ['private'] },
    cookie: 'private', detailUrl: 'https://private.invalid/book', token: 'private' });
  q.attach();
  await q.until(() => state.posts.length === 1);
  assert.deepEqual(JSON.parse(state.posts[0].context), {
    gallery: { title: '书名', originalTitle: '原题', language: 'Japanese', pages: 1,
      tags: { artist: ['画家'], group: ['社团'], character: ['主角'], parody: ['作品'] } },
    indices: [0]
  });
  const batch = saved(job.id).pending[0];
  assert.deepEqual(batch, { requestId: state.posts[0].requestId, indices: [0], session: 'batch_1' });
});

test('multiple image groups resume after each restart with the selected model and no duplicate pages', async t => {
  const { state, open, saved } = fixture(t);
  state.bytes = 8100000; state.weight = 190000;
  const q = open();
  const model = 'grok-4.7';
  const job = await q.create(5, 7, undefined, 'e', model);
  q.attach();
  await q.until(() => state.posts.length === 1);
  q.detach();
  assert.equal(q.fineCreating(job), true);
  assert.equal(saved(job.id).submitted, 2);
  assert.equal(saved(job.id).pending[0].session, 'batch_1');
  const next = open();
  next.attach();
  await next.until(() => state.posts.length === 3);
  next.detach();
  const sent = saved(job.id);
  assert.equal(sent.submitted, 5);
  assert.equal(next.fineCreating(sent), false);
  assert.equal(sent.percent, 100);
  assert.deepEqual(state.posts.map(p => p.indices), [[0, 1], [2, 3], [4]]);
  assert.deepEqual(state.hosted.map(p => p.index), [0,1,2,3,4]);
  assert.deepEqual(state.posts.map(p => p.model), [model, model, model]);
  assert.equal(new Set(state.posts.map(p => p.requestId)).size, 3);
  assert.deepEqual(state.posts.map(p => p.refs), [[thumbFor(2),thumbFor(3)], [thumbFor(0),thumbFor(1),thumbFor(4)], [thumbFor(2),thumbFor(3)]]);
  for (const post of state.posts) {
    assert.deepEqual(post.intent, { indices: post.indices, requestId: post.requestId, session: '' });
    assert.equal(JSON.parse(post.context).gallery.pages, 5);
  }
  state.results.set(1, done(1, 0));
  state.results.set(2, done(2, 3));
  state.results.set(3, done(4));
  const final = open();
  final.attach();
  await final.until(() => saved(job.id).state === 'done');
  assert.equal(state.posts.length, 3);
  assert.equal(saved(job.id).tokens, 300);
  assert.equal(saved(job.id).usd, 0.0000370368);
  assert.ok(saved(job.id).sheets.every(s => s.done));
});

test('one oversized original aborts the full plan before posting even the smaller preceding batches', async t => {
  const { state, open, saved } = fixture(t);
  state.sizes = new Map([[pathFor(1), 17000000], [pathFor(3), 25 * 1024 * 1024 + 1]]);
  const q = open();
  const job = await q.create(5);
  q.attach();
  await q.until(() => job.state === 'failed');
  assert.match(job.error, /第 4 页.*25 MiB/);
  assert.deepEqual(state.plans[0].sizes, [119000, 17000000, 119000, 26214401, 119000]);
  assert.deepEqual(state.prepared, []);
  assert.deepEqual(state.creates, []);
  assert.deepEqual(state.posts, []);
  assert.deepEqual(saved(job.id).pending, []);
});

for (const bad of [[4, 5, 6], [4, 900]]) {
  test('invalid indices ' + bad + ' reject the output before applying any page', async t => {
    const { state, saved, open } = fixture(t);
    const q = open();
    const job = await q.create(6);
    state.results.set(1, done(...bad));
    q.attach();
    await q.until(() => job.state === 'failed');
    assert.equal(job.completed, 0);
    assert.equal(job.submitted, 0);
    assert.equal(job.tokens, 100);
    assert.ok(saved(job.id).sheets.every(s => !s.done && !s.regions.length));
    assert.equal(q.timers.size, 0);
    state.results.set(2, done(5, 4, 3, 2, 1, 0));
    q.jobs.resume(job.id);
    await q.until(() => job.state === 'done');
    assert.equal(job.tokens, 200);
    assert.equal(job.usd, 0.0000246912);
    assert.equal(job.completed, 6);
  });
}

test('incremental translation follows stable image IDs through insertions and reordering within one site', async t => {
  const { state, saved, open } = fixture(t);
  const q = open();
  const base = await q.create(3);
  state.results.set(1, done(2, 1, 0));
  q.attach();
  await q.until(() => base.state === 'done');
  state.ids = ['id2', 'new', 'id0', 'id1'];
  state.results.set(2, done(1));
  const updated = await q.create(4, 8, base);
  assert.equal(q.jobs.busy('e', 7), true);
  await q.until(() => updated.state === 'done');
  assert.deepEqual(state.posts[1].indices, [1]);
  assert.deepEqual(JSON.parse(state.posts[1].context).indices, [1]);
  assert.doesNotMatch(state.posts[1].context, /译文/);
  assert.deepEqual(state.prepared.map(p => p.paths), [[pathFor(0), pathFor(1), pathFor(2)], [pathFor(1, 8)]]);
  assert.equal(updated.reused, 3);
  assert.equal(updated.completed, 4);
  assert.deepEqual(saved(updated.id).sheets.map(s => s.regions), [2, 1, 0, 1].map(i => page(i).regions));
  assert.equal(saved(base.id).sheets.length, 3);
  const other = await q.create(4, 9, updated, 'ex');
  await q.until(() => state.posts.length === 3);
  assert.equal(other.reused, 0);
  assert.deepEqual(state.posts[2].indices, [0, 1, 2, 3]);
});

test('a lost add is reconciled by batch and request ID, rejecting another key and never resubmitting', async t => {
  const { state, saved, open } = fixture(t);
  const q = open();
  const job = await q.create(2);
  state.reject = lost();
  q.attach();
  await q.until(() => job.state === 'failed');
  q.detach();
  const requestId = state.posts[0].requestId;
  assert.deepEqual(saved(job.id).pending, [{ indices: [0, 1], session: '', requestId, uploadError: 'response lost' }]);
  assert.equal(q.jobs.canResubmit(job), false);
  state.reject = undefined;
  state.key = 'xai-other';
  const next = open();
  const resumed = next.jobs.list()[0];
  next.attach();
  next.jobs.resume(job.id);
  await next.until(() => resumed.state === 'failed');
  assert.match(resumed.error, /API Key/);
  assert.deepEqual(state.lookups, []);
  assert.deepEqual(state.polls, []);
  state.key = key;
  state.hidden = true;
  next.jobs.resume(job.id);
  await next.until(() => resumed.state === 'failed');
  assert.match(resumed.error, /response lost/);
  assert.equal(saved(job.id).pending[0].requestId, requestId);
  state.hidden = false;
  state.results.set(1, done(1, 0));
  next.jobs.resume(job.id);
  await next.until(() => resumed.state === 'done');
  assert.deepEqual(state.lookups, [{ batchId: 'batch_1', requestId }, { batchId: 'batch_1', requestId }]);
  assert.deepEqual(state.polls, ['batch_1']);
  assert.equal(state.prepared.length, 1);
  assert.equal(state.creates.length, 1);
  assert.equal(state.posts.length, 1);
  assert.equal(resumed.completed, 2);
});

test('a crash after acceptance but before persisting its receipt reconciles on restart', async t => {
  const { state, saved, open, fileIo } = fixture(t);
  const q = open();
  const job = await q.create(1);
  fileIo.renameSync = (from, to) => {
    if (state.posts.length) throw new Error('disk unavailable');
    fs.renameSync(from, to);
  };
  q.attach();
  await q.until(() => job.state === 'failed');
  q.detach();
  const receipt = saved(job.id);
  assert.equal(receipt.state, 'active');
  assert.equal(receipt.batchId, 'batch_1');
  assert.equal(receipt.pending[0].session, '');
  fileIo.renameSync = fs.renameSync;
  state.results.set(1, done(0));
  const next = open();
  next.attach();
  await next.until(() => saved(job.id).state === 'done');
  assert.deepEqual(state.lookups, [{ batchId: 'batch_1', requestId: state.posts[0].requestId }]);
  assert.equal(state.posts.length, 1);
  assert.equal(state.creates.length, 1);
});

test('all originals are submitted, including pages with no speech, and empty cloud regions preserve artwork', async t => {
  const { state, open, saved } = fixture(t);
  const q = open();
  const job = await q.create(3);
  q.attach();
  await q.until(() => state.posts.length);
  assert.equal(job.submitted, 3);
  assert.equal(job.completed, 0);
  assert.deepEqual(state.posts[0].indices, [0, 1, 2]);
  state.results.set(1, { ...raw(JSON.stringify({ status: 'inline', reason: 'none',
    pages: [outputPage(0), { index: 1, complete: true, regions: [] }, outputPage(2)] }), 100), usd: -1 });
  await q.until(() => job.state === 'done');
  assert.deepEqual(saved(job.id).sheets.map(s => s.regions), [page(0).regions, [], page(2).regions]);
  assert.equal(job.completed, 3);
  assert.equal(job.tokens, 100);
  assert.equal(job.missingCost, true);
  assert.equal(job.usd, -1);
});

test('a missing original fails before batch creation and a repaired download resumes', async t => {
  const { state, open, saved } = fixture(t);
  state.missing = true;
  const q = open();
  const job = await q.create(3);
  q.attach();
  await q.until(() => job.state === 'failed');
  assert.match(job.error, /第 1 页/);
  assert.equal(job.submitted, 0);
  assert.equal(job.tokens, 0);
  assert.equal(q.jobs.latest('e', 7, 'token-7'), undefined);
  assert.deepEqual(saved(job.id).pending, []);
  assert.deepEqual(state.posts, []);
  assert.deepEqual(state.creates, []);
  assert.deepEqual(state.polls, []);
  assert.deepEqual(state.prepared, []);
  state.missing = false;
  state.results.set(1, done(0, 1, 2));
  q.jobs.resume(job.id);
  await q.until(() => job.state === 'done');
  assert.deepEqual(state.posts.map(post => post.indices), [[0, 1, 2]]);
  assert.equal(job.completed, 3);
  assert.equal(job.submitted, 3);
});

test('poll or result GET failures preserve the original request through restart', async t => {
  const { state, open, saved } = fixture(t);
  const q = open();
  const job = await q.create(2);
  state.statusError = new Error('status offline');
  q.attach();
  await q.until(() => job.state === 'failed');
  q.detach();
  assert.equal(q.jobs.canResubmit(job), false);
  assert.equal(saved(job.id).pending[0].session, 'batch_1');
  state.statusError = undefined;
  state.readError = new Error('results offline');
  state.results.set(1, done(0,1));
  const next = open();
  next.attach();
  next.jobs.resume(job.id);
  await next.until(() => saved(job.id).state === 'failed');
  assert.equal(saved(job.id).pending[0].session, 'batch_1');
  state.readError = undefined;
  next.jobs.resume(job.id);
  await next.until(() => saved(job.id).state === 'done');
  assert.equal(saved(job.id).tokens, 100);
  assert.equal(saved(job.id).usd, 0.0000123456);
  assert.equal(state.posts.length, 1);
  assert.equal(state.creates.length, 1);
  assert.equal(state.prepared.length, 1);
  assert.deepEqual(state.polls, ['batch_1', 'batch_1', 'batch_1']);
});

test('a definitively rejected add leaves no billable intent and allows an explicit retry', async t => {
  const { state, saved, open } = fixture(t);
  const q = open();
  const job = await q.create(1);
  state.reject = new Error('quota');
  q.attach();
  await q.until(() => job.state === 'failed');
  assert.deepEqual(saved(job.id).pending, []);
  assert.equal(job.submitted, 0);
  state.reject = undefined;
  state.results.set(2, done(0));
  q.jobs.resume(job.id);
  await q.until(() => job.state === 'done');
  assert.equal(state.posts.length, 2);
  assert.deepEqual(state.lookups, []);
});

test('changing keys during image preparation blocks submission until the original key returns', async t => {
  const { state, open } = fixture(t);
  const q = open();
  const job = await q.create(1);
  state.imageHook = () => { state.key = 'xai-other'; };
  q.attach();
  await q.until(() => job.state === 'failed');
  assert.match(job.error, /API Key/);
  assert.equal(state.posts.length, 0);
  state.imageHook = undefined;
  state.key = key;
  state.results.set(1, done(0));
  q.jobs.resume(job.id);
  await q.until(() => job.state === 'done');
  assert.deepEqual(state.posts.map(p => p.apiKey), [key]);
});

test('a different key cannot poll or cancel an accepted batch after reopening', async t => {
  const { state, open, saved } = fixture(t);
  const q = open();
  const job = await q.create(2);
  q.attach();
  await q.until(() => state.posts.length === 1);
  q.detach();
  state.key = 'xai-other';
  const next = open();
  next.attach();
  await next.until(() => saved(job.id).state === 'failed');
  assert.match(saved(job.id).error, /API Key/);
  next.jobs.stop(job.id);
  await next.until(() => saved(job.id).state === 'stopping' && saved(job.id).error);
  assert.match(saved(job.id).error, /API Key/);
  assert.equal(saved(job.id).pending[0].session, 'batch_1');
  assert.deepEqual(state.polls, []);
  assert.deepEqual(state.cancels, []);
  state.key = key;
  next.jobs.stop(job.id);
  await next.until(() => state.cancels.length === 1);
  state.cancelled = true;
  await next.until(() => saved(job.id).state === 'cancelled');
  assert.deepEqual(state.cancels, ['batch_1']);
  assert.equal(state.posts.length, 1);
});

test('only explicit approval and a matching remote request allow reading with a replacement key', async t => {
  const { state, open, saved } = fixture(t);
  const first = open();
  const job = await first.create(2);
  first.attach();
  await first.until(() => job.added === 1);
  first.detach();
  state.key = '';
  const next = open();
  const row = next.jobs.list()[0];
  next.attach();
  await next.until(() => row.state === 'failed');
  assert.match(row.error, /未找到 Grok API Key/);
  assert.equal(next.jobs.canRecoverRead(row), true);
  state.key = 'xai-replacement';
  next.jobs.resume(job.id);
  await next.until(() => row.state === 'failed');
  assert.deepEqual(state.lookups, []);
  assert.deepEqual(state.polls, []);
  state.allowedReader = state.key;
  state.hidden = true;
  next.jobs.recoverRead(job.id);
  await next.until(() => row.state === 'failed');
  assert.equal(row.readFingerprint, undefined);
  assert.equal(state.lookups.length, 1);
  assert.deepEqual(state.polls, []);
  state.hidden = false;
  next.jobs.recoverRead(job.id);
  await next.until(() => state.polls.length === 1);
  next.detach();
  assert.equal(saved(job.id).fingerprint, job.fingerprint);
  assert.ok(saved(job.id).readFingerprint);
  assert.ok(!JSON.stringify(saved(job.id)).includes(state.key));
  state.results.set(1, done(1,0));
  const reopened = open();
  reopened.attach();
  await reopened.until(() => saved(job.id).state === 'done');
  assert.equal(state.posts.length, 1);
  assert.equal(state.creates.length, 1);
  assert.equal(state.lookups.length, 2);
  assert.deepEqual(state.cancels, []);
});

test('a read-only key cannot cancel or resubmit, or claim an unconfirmed upload', async t => {
  const { state, open } = fixture(t);
  const q = open();
  const job = await q.create(2);
  state.reject = lost();
  q.attach();
  await q.until(() => job.state === 'failed');
  state.key = state.allowedReader = 'xai-replacement';
  q.jobs.resume(job.id);
  await q.until(() => job.state === 'failed');
  assert.equal(q.jobs.canRecoverRead(job), false);
  q.jobs.recoverRead(job.id);
  assert.deepEqual(state.lookups, []);
  state.key = key;
  state.reject = undefined;
  q.jobs.resume(job.id);
  await q.until(() => job.added === 1);
  state.key = state.allowedReader;
  await q.until(() => job.state === 'failed');
  q.jobs.recoverRead(job.id);
  await q.until(() => !!job.readFingerprint);
  q.jobs.stop(job.id);
  await q.until(() => job.state === 'stopping' && !!job.error);
  assert.deepEqual(state.cancels, []);
  assert.equal(state.posts.length, 1);
});

test('cancelling one batch waits for final status, survives restart, and accounts for finished requests', async t => {
  const { state, saved, open } = fixture(t);
  const q = open();
  state.bytes = 2190000; state.weight = 50000;
  const job = await q.create(17);
  q.attach();
  await q.until(() => job.submitted === 17);
  assert.equal(state.posts.length, 3);
  q.jobs.stop(job.id);
  await q.until(() => state.cancels.length === 1);
  q.detach();
  assert.equal(saved(job.id).state, 'stopping');
  state.results.set(1, done(0,1,2,3,4,5,6,7));
  state.cancelled = true;
  const next = open();
  next.attach();
  await next.until(() => saved(job.id).state === 'cancelled');
  assert.deepEqual(state.cancels, ['batch_1']);
  assert.equal(saved(job.id).tokens, 100);
  assert.deepEqual(saved(job.id).sheets, []);
  assert.equal(next.timers.size, 0);
  assert.equal(next.jobs.busy('e', 7), false);
});

test('image read failure on the second group preserves the first request across restart', async t => {
  const { state, saved, open } = fixture(t);
  state.bytes = 8100000; state.weight = 190000;
  const q = open();
  const job = await q.create(4);
  state.failImageAt = 3;
  q.attach();
  await q.until(() => job.state === 'failed');
  assert.match(job.error, /读取图片失败/);
  assert.deepEqual(state.posts.map(p => p.indices), [[0, 1]]);
  assert.deepEqual(saved(job.id).pending.map(p => p.session), ['batch_1']);
  assert.equal(saved(job.id).submitted, 2);
  assert.ok(job.percent > 5 && job.percent < 100);
  q.detach();
  state.failImageAt = undefined;
  const next = open();
  next.attach();
  state.results.set(1, done(0, 1));
  state.results.set(2, done(3, 2));
  next.jobs.resume(job.id);
  await next.until(() => saved(job.id).state === 'done');
  assert.deepEqual(state.posts.map(p => p.indices), [[0, 1], [2, 3]]);
  assert.deepEqual(state.hosted.map(p => p.index), [0,1,2,3]);
  assert.ok(saved(job.id).sheets.every(s => s.done));
  assert.equal(saved(job.id).percent, 100);
});

test('local file changes abort creation before uploading or billing', async t => {
  const { state, open } = fixture(t);
  const q = open();
  const job = await q.create(2);
  q.attach();
  await q.until(() => job.sheets.length === 2);
  state.changed = true;
  await q.until(() => job.state === 'failed');
  assert.match(job.error, /文件已变化/);
  assert.equal(state.posts.length, 0);
});

test('downloads are rechecked after encoding and a replacement during image preparation prevents submission', async t => {
  const { state, open } = fixture(t);
  const q = open();
  const job = await q.create(2);
  state.imageHook = i => { if (i === 1) state.changed = true; };
  q.attach();
  await q.until(() => job.state === 'failed');
  assert.match(job.error, /文件已变化/);
  assert.deepEqual(state.posts, []);
});

test('stop during image preparation clears checkpoints and leaves no cloud task or cached page', async t => {
  const { state, saved, open } = fixture(t);
  const q = open();
  const job = await q.create(15);
  state.imageHook = i => { if (i === 3) q.jobs.stop(job.id); };
  q.attach();
  await q.until(() => job.state === 'cancelled');
  assert.equal(state.prepared.length, 1);
  assert.deepEqual(saved(job.id).sheets, []);
  assert.deepEqual(saved(job.id).pending, []);
  assert.deepEqual(state.posts, []);
  assert.deepEqual(state.polls, []);
});

test('a Grok receipt missing its model cannot fall back to a default for a paid submission', async t => {
  const { state, open, saved, replaceReceipt } = fixture(t);
  const job = await open().create(1);
  replaceReceipt(job.id, { model: undefined });
  const q = open();
  q.attach();
  await q.until(() => saved(job.id).state === 'failed');
  assert.match(saved(job.id).error, /模型/);
  assert.deepEqual(state.posts, []);
  assert.deepEqual(saved(job.id).pending, []);
});

test('a failed intent write blocks the billable request', async t => {
  const { state, open, fileIo } = fixture(t);
  const q = open();
  const job = await q.create(1);
  q.attach();
  await q.until(() => job.sheets.length === 1);
  fileIo.renameSync = (from, to) => {
    if (JSON.parse(fs.readFileSync(from, 'utf8')).pending.length) throw new Error('disk full');
    fs.renameSync(from, to);
  };
  await q.until(() => job.state === 'failed');
  assert.match(job.error, /存储/);
  assert.equal(state.posts.length, 0);
  assert.equal(job.submitted, 0);
  assert.equal(job.pending.length, 0);
});

test('reader opt-out survives restart and a full retranslation while another book defaults to on', async t => {
  const { state, saved, open } = fixture(t);
  const one = open();
  const old = await one.create(1);
  state.results.set(1, done(0));
  one.attach();
  await one.until(() => old.state === 'done');
  assert.equal(old.enabled, true);
  one.jobs.setEnabled(old, false);
  one.detach();
  const two = open();
  const previous = two.jobs.latest('e', 7, 'token-7');
  assert.equal(previous.enabled, false);
  const replacement = await two.create(1);
  two.attach();
  await two.until(() => replacement.submitted === 1);
  assert.equal(two.jobs.latest('e', 7, 'token-7'), previous);
  state.results.set(2, done(0));
  await two.until(() => replacement.state === 'done');
  assert.equal(saved(replacement.id).enabled, false);
  assert.equal(two.jobs.latest('e', 7, 'token-7'), replacement);
  state.results.set(3, done(0));
  const other = await two.create(1, 9);
  await two.until(() => other.state === 'done');
  assert.equal(saved(other.id).enabled, true);
  assert.equal(state.posts.length, 3);
});

test('partial output survives restart, with image preparation and a new paid submission only for missing pages', async t => {
  const { state, saved, open } = fixture(t);
  const one = open();
  const job = await one.create(6);
  state.results.set(1, { ...done(5, 4), usd: -1 });
  one.attach();
  await one.until(() => job.state === 'failed');
  one.detach();
  assert.equal(saved(job.id).completed, 2);
  assert.equal(saved(job.id).tokens, 100);
  const next = open();
  next.attach();
  assert.equal(next.jobs.list()[0].state, 'failed');
  assert.equal(state.posts.length, 1);
  state.results.set(2, done(2, 0, 3, 1));
  next.jobs.resume(job.id);
  await next.until(() => saved(job.id).state === 'done');
  assert.deepEqual(state.posts[1].indices, [0, 1, 2, 3]);
  assert.deepEqual(state.prepared.map(p => p.indices), [[0, 1, 2, 3, 4, 5], [0, 1, 2, 3]]);
  assert.equal(saved(job.id).tokens, 200);
  assert.equal(saved(job.id).missingCost, true);
});

test('pausing mid-group persists the local queue and resuming rebuilds only the unsubmitted group', async t => {
  const { state, saved, open } = fixture(t);
  state.bytes = 8100000; state.weight = 190000;
  const q = open();
  const job = await q.create(4);
  state.imageHook = i => { if (i === 2) q.jobs.pause(job.id); };
  q.attach();
  await q.until(() => job.state === 'paused');
  q.detach();
  assert.equal(saved(job.id).submitted, 2);
  assert.deepEqual(state.posts.map(post => post.indices), [[0, 1]]);
  assert.deepEqual(saved(job.id).pending.map(p => p.session), ['batch_1']);
  state.imageHook = undefined;
  const next = open();
  next.attach();
  await next.until(() => state.polls.length > 0);
  assert.equal(state.posts.length, 1);
  state.results.set(1, done(0, 1));
  state.results.set(2, done(3, 2));
  next.jobs.resume(job.id);
  await next.until(() => saved(job.id).state === 'done');
  assert.deepEqual(state.hosted.map(p => p.index), [0,1,2,3]);
  assert.deepEqual(state.posts.map(post => post.indices), [[0, 1], [2, 3]]);
});

test('detaching during image preparation restarts only the unsubmitted group', async t => {
  const { state, saved, open } = fixture(t);
  const first = open();
  state.bytes = 2190000; state.weight = 50000;
  const job = await first.create(13);
  state.imageHook = i => { if (i === 10) first.detach(); };
  first.attach();
  await first.until(() => state.hosted.length >= 8 && state.posts.length === 1 && first.timers.size === 0);
  assert.equal(saved(job.id).state, 'active');
  assert.equal(saved(job.id).pending.length, 1);
  assert.equal(state.posts.length, 1);
  state.imageHook = undefined;
  const restored = open();
  restored.attach();
  await restored.until(() => state.posts.length === 2);
  assert.deepEqual([...new Set(state.hosted.map(p => p.index))].sort((a,b)=>a-b), Array.from({length:13}, (_,i)=>i));
  assert.equal(saved(job.id).pending[1].session, 'batch_1');
  assert.equal(state.creates.length, 1);
});

test('an uncertain second add blocks later submissions until it can be reconciled', async t => {
  const { state, saved, open } = fixture(t);
  state.bytes = 10000000; state.weight = 220000;
  const first = open();
  const job = await first.create(3);
  first.attach();
  await first.until(() => state.posts.length === 1);
  state.reject = lost();
  await first.until(() => job.state === 'failed');
  first.detach();
  assert.deepEqual(state.posts.map(p => p.indices), [[0], [1]]);
  assert.deepEqual(saved(job.id).pending.map(p => p.session), ['batch_1', '']);
  const next = open();
  state.reject = undefined;
  state.hidden = true;
  next.attach();
  next.jobs.resume(job.id);
  await next.until(() => saved(job.id).state === 'failed');
  assert.equal(state.posts.length, 2);
  assert.equal(state.lookups[0].requestId, state.posts[1].requestId);
  state.hidden = false;
  for (let i = 0; i < 3; i++) state.results.set(i + 1, done(i));
  next.jobs.resume(job.id);
  await next.until(() => saved(job.id).state === 'done');
  assert.deepEqual(state.posts.map(p => p.indices), [[0], [1], [2]]);
  assert.equal(state.creates.length, 1);
  assert.equal(saved(job.id).tokens, 300);
});

test('partial failure in one group does not discard good results from the other groups', async t => {
  const { state, saved, open } = fixture(t);
  state.bytes = 8100000; state.weight = 190000;
  const q = open();
  const job = await q.create(5);
  state.results.set(1, done(0));
  state.results.set(2, done(2, 3));
  state.results.set(3, done(4));
  q.attach();
  await q.until(() => job.state === 'failed');
  q.detach();
  assert.equal(saved(job.id).completed, 4);
  assert.equal(saved(job.id).submitted, 4);
  assert.equal(saved(job.id).tokens, 300);
  assert.deepEqual(saved(job.id).pending, []);
  assert.deepEqual(saved(job.id).sheets.map(s => s.done), [true, false, true, true, true]);
  const next = open();
  next.attach();
  assert.equal(next.jobs.list()[0].state, 'failed');
  assert.equal(state.posts.length, 3);
  state.results.set(4, done(1));
  next.jobs.resume(job.id);
  await next.until(() => saved(job.id).state === 'done');
  assert.deepEqual(state.posts.map(p => p.indices), [[0, 1], [2, 3], [4], [1]]);
  assert.deepEqual(state.posts.map(p => p.batchId), ['batch_1', 'batch_1', 'batch_1', 'batch_2']);
  assert.equal(saved(job.id).tokens, 400);
});

test('multiple malformed responses can be replaced as a group, preserving snapshots without double counting', async t => {
  const { state, saved, open, fileIo } = fixture(t);
  state.bytes = 10000000; state.weight = 220000;
  const q = open();
  const job = await q.create(3);
  for (const id of [1, 3]) {
    state.results.set(id, { ...malformed(), usd: -1 });
  }
  state.results.set(2, { ...done(1), usd: -1 });
  q.attach();
  await q.until(() => job.state === 'failed');
  assert.equal(q.jobs.canResubmit(job), true);
  const failed = saved(job.id);
  assert.equal(failed.completed, 1);
  assert.equal(failed.tokens, 100);
  assert.deepEqual(failed.pending.map(p => p.tokens), [40, 40]);
  fileIo.renameSync = () => { throw new Error('disk full'); };
  q.jobs.resubmit(job.id);
  assert.equal(job.state, 'failed');
  assert.equal(job.tokens, failed.tokens);
  assert.equal(job.submitted, failed.submitted);
  assert.equal(job.batchId, failed.batchId);
  assert.equal(job.expiresAt, failed.expiresAt);
  assert.equal(job.added, failed.added);
  assert.deepEqual(structuredClone(job.pending), failed.pending);
  q.detach();
  fileIo.renameSync = fs.renameSync;
  const next = open();
  next.attach();
  const resumed = next.jobs.list()[0];
  assert.equal(next.jobs.canResubmit(resumed), true);
  state.results.set(4, { ...done(0), usd: -1 });
  state.results.set(5, { ...done(2), usd: -1 });
  next.jobs.resubmit(job.id);
  next.jobs.resubmit(job.id);
  await next.until(() => resumed.state === 'done');
  const final = saved(job.id);
  assert.equal(final.tokens, 380);
  assert.equal(final.usd, -1);
  assert.equal(final.missingCost, true);
  assert.deepEqual(state.posts.map(p => p.indices), [[0], [1], [2], [0], [2]]);
  assert.equal(new Set(state.posts.map(p => p.requestId)).size, 5);
});

test('finished groups are applied before the whole batch ends and are not requested again after restart', async t => {
  const { state, saved, open } = fixture(t);
  state.bytes = 10000000; state.weight = 220000;
  const q = open();
  const job = await q.create(3);
  state.results.set(2, done(1));
  q.attach();
  await q.until(() => job.completed === 1);
  q.detach();
  const partial = saved(job.id);
  assert.equal(partial.state, 'active');
  assert.equal(partial.added, 3);
  assert.equal(partial.expiresAt, state.expiry);
  assert.equal(partial.tokens, 100);
  assert.equal(partial.usd, 0.0000123456);
  assert.deepEqual(partial.sheets.map(s => s.done), [false, true, false]);
  assert.deepEqual(partial.pending.map(g => g.indices), [[0], [2]]);
  assert.equal(q.fineCreating(job), false);
  const next = open();
  state.missing = true;
  next.attach();
  await next.until(() => state.polls.length > 1);
  assert.equal(state.reads.length, 1, 'no result fetch when completed counts have not changed');
  state.results.set(1, done(0));
  state.results.set(3, done(2));
  await next.until(() => saved(job.id).state === 'failed');
  assert.equal(saved(job.id).completed,3);
  assert.match(saved(job.id).error,/第 1 页/);
  state.missing = false;
  next.jobs.resume(job.id);
  await next.until(() => saved(job.id).state === 'done');
  assert.equal(state.posts.length, 3);
  assert.equal(state.creates.length, 1);
  assert.deepEqual(state.reads[1].wanted, [state.posts[0].requestId, state.posts[2].requestId]);
  assert.equal(saved(job.id).tokens, 300);
  assert.equal(saved(job.id).usd, 0.0000370368);
  assert.equal(saved(job.id).replies.filter(r => r.kind !== 'overview').length, 3);
});

for (const reason of ['duplicate', 'unknown', 'missing']) {
  test(reason + ' response ID prevents completion without authorizing another paid submission', async t => {
    const { state, saved, open } = fixture(t);
    const q = open();
    const job = await q.create(1);
    state.results.set(1, done(0));
    state.changeAnswers = answers => {
      if (reason === 'duplicate') return [...answers, answers[0]];
      if (reason === 'unknown') return [...answers, { ...answers[0], requestId: randomUUID() }];
      return [];
    };
    q.attach();
    await q.until(() => job.state === 'failed');
    assert.equal(job.completed, 0);
    assert.equal(job.tokens, 0);
    assert.equal(q.jobs.canResubmit(job), false);
    assert.equal(saved(job.id).pending[0].requestId, state.posts[0].requestId);
    state.changeAnswers = undefined;
    q.jobs.resume(job.id);
    await q.until(() => job.state === 'done');
    assert.equal(state.creates.length, 1);
    assert.equal(state.posts.length, 1);
    assert.equal(saved(job.id).tokens, 100);
  });
}

test('failure creating an empty batch never sends images and retry creates a fresh batch', async t => {
  const { state, saved, open } = fixture(t);
  const q = open();
  const job = await q.create(1);
  state.createError = new Error('network');
  q.attach();
  await q.until(() => job.state === 'failed');
  assert.deepEqual(state.posts, []);
  assert.deepEqual(saved(job.id).pending, []);
  assert.equal(saved(job.id).submitted, 0);
  assert.ok(!saved(job.id).batchId);
  state.createError = undefined;
  state.results.set(1, done(0));
  q.jobs.resume(job.id);
  await q.until(() => job.state === 'done');
  assert.equal(state.creates.length, 2);
  assert.deepEqual(state.posts.map(p => p.batchId), ['batch_2']);
});

test('removing the key while the empty batch is being created blocks sending the images', async t => {
  const { state, saved, open } = fixture(t);
  const q = open();
  const job = await q.create(1);
  state.onCreate = () => { state.key = ''; };
  q.attach();
  await q.until(() => job.state === 'failed');
  assert.match(job.error, /API Key/);
  assert.equal(saved(job.id).batchId, 'batch_1');
  assert.deepEqual(saved(job.id).pending, []);
  assert.deepEqual(state.posts, []);
  state.onCreate = undefined;
  state.key = key;
  state.results.set(1, done(0));
  q.jobs.resume(job.id);
  await q.until(() => job.state === 'done');
  assert.equal(state.creates.length, 1);
  assert.deepEqual(state.posts.map(p => p.batchId), ['batch_1']);
});

test('an edition with all stable page IDs reuses translations without creating another batch', async t => {
  const { state, open, saved } = fixture(t);
  const q = open();
  const first = await q.create(2);
  state.results.set(1, done(0, 1));
  q.attach();
  await q.until(() => first.state === 'done');
  state.ids = ['id1','id0'];
  const updated = await q.create(2, 8, first);
  await q.until(() => updated.state === 'done');
  assert.equal(updated.reused, 2);
  assert.equal(updated.submitted, 0);
  assert.equal(updated.tokens, 0);
  assert.deepEqual(saved(updated.id).sheets.map(s => s.regions), [page(1).regions, page(0).regions]);
  assert.equal(state.creates.length, 1);
  assert.equal(state.prepared.length, 1);
  assert.equal(state.posts.length, 1);
});

test('malformed output in a mixed batch cannot trigger replacement of pending requests', async t => {
  const { state, saved, open } = fixture(t);
  state.bytes = 10000000; state.weight = 220000;
  const q = open();
  const job = await q.create(3);
  state.results.set(1, malformed());
  state.results.set(2, done(1));
  q.attach();
  await q.until(() => job.state === 'failed');
  assert.equal(q.jobs.canResubmit(job), false);
  assert.equal(saved(job.id).completed, 1);
  q.jobs.resubmit(job.id);
  assert.equal(job.state, 'failed');
  assert.equal(state.posts.length, 3);
  state.results.set(1, done(0));
  state.results.set(3, done(2));
  q.jobs.resume(job.id);
  await q.until(() => job.state === 'done');
  assert.equal(saved(job.id).tokens, 300);
  assert.equal(state.creates.length, 1);
  assert.equal(state.posts.length, 3);
});

test('manual repair uses the same request ID only after both the listing and the aggregate confirm absence', async t => {
  const { state, saved, open } = fixture(t);
  state.bytes = 10000000; state.weight = 220000;
  const q = open();
  const job = await q.create(3);
  q.attach();
  await q.until(() => state.posts.length === 1);
  state.reject = lost();
  await q.until(() => job.state === 'failed');
  const id = state.posts[1].requestId;
  state.reject = undefined;
  state.hidden = true;
  q.jobs.retryAbsent(job.id, id);
  assert.equal(job.state, 'failed', 'no repair before a successful cloud lookup');
  q.jobs.resume(job.id);
  await q.until(() => job.state === 'failed');
  assert.equal(saved(job.id).pending[1].unlisted, true);
  q.jobs.retryAbsent(job.id, id);
  await q.until(() => job.state === 'failed');
  assert.match(job.error,/总数/);
  assert.equal(state.posts.length,2);
  state.posts[1].accepted = false;
  state.hidden = false;
  q.jobs.retryAbsent(job.id, 'old-request-id');
  assert.equal(job.state, 'failed');
  q.jobs.retryAbsent(job.id, id);
  state.results.set(1, done(0));
  state.results.set(3, done(1));
  state.results.set(4, done(2));
  await q.until(() => job.state === 'done');
  assert.equal(state.posts[2].requestId, id);
  assert.deepEqual(state.posts.map(p => p.indices), [[0],[1],[1],[2]]);
  assert.equal(job.added, 3);
  assert.equal(job.submitted, 3);
  assert.equal(job.tokens, 300);
  assert.equal(state.creates.length, 1);
});

test('manual repair rechecks delayed acknowledgements before sending any bytes', async t => {
  const { state, open } = fixture(t);
  const q = open();
  const job = await q.create(1);
  state.reject = lost();
  q.attach();
  await q.until(() => job.state === 'failed');
  state.reject = undefined;
  state.hidden = true;
  q.jobs.resume(job.id);
  await q.until(() => job.state === 'failed');
  state.hidden = false;
  state.results.set(1, done(0));
  q.jobs.retryAbsent(job.id, state.posts[0].requestId);
  await q.until(() => job.state === 'done');
  assert.equal(state.posts.length, 1);
  assert.equal(state.lookups.length, 2);
  assert.equal(job.added, 1);
});

function oversized() {
  return Object.assign(new Error('request too large'), {name:'FineRequestTooLarge'});
}

test('100 pages within budget use a single Batch request, without thumbnail generation or an additional charge', async t => {
  const { state, open, saved } = fixture(t);
  const q = open();
  const job = await q.create(100);
  const pages = Array.from({length:100},(_,i)=>i);
  state.bytes = 176123;
  state.sizes = new Map([[pathFor(0),176135]]);
  state.weight = 3175;
  state.results.set(1,done(...pages));
  q.attach();
  await q.until(() => job.state === 'done');
  assert.deepEqual(state.hosted,[]);
  assert.deepEqual(state.thumbnails,[]);
  assert.deepEqual(state.weights,pages);
  assert.equal(state.posts.length,1);
  assert.equal(state.uploads.length,1);
  assert.equal(state.creates.length,1);
  assert.deepEqual(state.deletes,['file_0']);
  assert.equal(saved(job.id).fileBatch,undefined);
  assert.deepEqual(state.posts[0].indices,pages);
  assert.deepEqual(state.posts[0].images,pages.map(urlFor));
  assert.deepEqual(state.posts[0].refs,[]);
  assert.match(state.posts[0].instructions,/通读.*人物关系.*再逐页翻译/);
  assert.equal(state.posts[0].guide,undefined);
  assert.equal(job.tokens,100);
  assert.equal(job.usd,.0000123456);
  assert.equal(job.replies.length,1);
  assert.doesNotMatch(JSON.stringify(saved(job.id)),/base64|data:image|xai-mock|input_image/);
});

test('manual retry of a timed-out 100-page read plans one batch from saved page sizes', async t => {
  const { state, open, saved, replaceReceipt } = fixture(t);
  state.bytes = 176123;
  state.sizes = new Map([[pathFor(0), 176135]]);
  const first = open();
  const job = await first.create(100);
  first.attach();
  await first.until(() => job.sheets.length === 100);
  first.detach();
  const sheets = saved(job.id).sheets.map((sheet, i) => ({ ...sheet, weight: i < 60 ? 3174 : 3175 }));
  replaceReceipt(job.id, { state: 'failed', error: '预读超时', missingCost: true, sheets,
    reading: { cursor: 0, guide: '', breaks: [], inFlight: '' } });
  const next = open();
  next.attach();
  assert.equal(next.jobs.list()[0].state, 'failed');
  assert.equal(next.timers.size, 0);
  next.jobs.resume(job.id);
  await next.until(() => saved(job.id).added === 1);
  assert.equal(state.posts.length, 1);
  assert.equal(state.posts[0].indices.length, 100);
  assert.deepEqual(state.hosted, []);
  assert.deepEqual(state.weights, []);
  assert.equal(saved(job.id).missingCost, true);
});

test('a rejected oversized inline submission cannot switch to public hosting without separate consent', async t => {
  const {state,open,saved} = fixture(t);
  const q=open();
  const job=await q.create(6,7,undefined,'e',undefined,false,false);
  state.maxAdd=3;
  q.attach();
  await q.until(()=>job.state==='failed');
  assert.equal(state.hosted.length,0);
  assert.equal(saved(job.id).route,'files');
  q.jobs.resume(job.id, true);
  await q.until(()=>job.submitted===6 && job.added===2);
  assert.equal(job.tokens,0);
  assert.equal(state.posts[0].accepted,false);
  assert.deepEqual(state.posts.filter(p=>p.accepted).map(p=>p.indices),[[0,1,2],[3,4,5]]);
  assert.equal(state.hosted.length,6);
  assert.equal(state.creates.length,1);
});

test('a size failure reported after acceptance only resplits on a confirmed retry', async t => {
  const {state,open}=fixture(t);
  const q=open();
  const job=await q.create(4);
  state.results.set(1,{...raw('',10,.001),error:'超出容量',tooLarge:true});
  q.attach();
  await q.until(()=>job.state==='failed');
  assert.equal(state.posts.length,1);
  assert.equal(job.tokens,10);
  q.jobs.resume(job.id);
  await q.until(()=>state.posts.length===3);
  assert.deepEqual(state.posts.map(p=>p.indices),[[0,1,2,3],[0,1],[2,3]]);
  assert.ok(!state.posts.some(p=>p.guide));
});

test('a changed edition cannot turn free reuse into a paid request and updates only target new pages', async t => {
  const {state,open}=fixture(t);
  const q=open();
  state.bytes=10000000; state.weight=220000;
  const base=await q.create(2);
  state.results.set(1,done(0));
  state.results.set(2,done(1));
  q.attach();
  await q.until(()=>base.state==='done');
  const stale=await q.create(3,8,base,'e','grok-4.7',true);
  await q.until(()=>stale.state==='failed');
  assert.match(stale.error,/复用.*变化/);
  assert.ok(!state.posts.some(p=>p.guide));
  q.jobs.stop(stale.id);
  await q.until(()=>stale.state==='cancelled');
  const update=await q.create(3,8,base);
  await q.until(()=>update.submitted===1);
  assert.ok(!state.posts.some(p=>p.guide));
  assert.equal(state.posts[2].guide,undefined);
  assert.deepEqual(state.posts[2].indices,[2]);
  assert.equal(update.reused,2);
});

test('stop during result retrieval takes priority over a rejected answer and still cancels the batch', async t => {
  const {state,open}=fixture(t);
  const q=open();
  state.bytes=10000000; state.weight=220000;
  const job=await q.create(2);
  state.results.set(1,{...raw('拒绝'),refusal:true});
  state.changeAnswers=answers=>{
    state.changeAnswers=undefined;
    q.jobs.stop(job.id);
    return answers;
  };
  q.attach();
  await q.until(()=>state.cancels.length===1);
  assert.equal(job.state,'stopping');
  assert.equal(job.error,'');
  state.cancelled=true;
  await q.until(()=>job.state==='cancelled');
  assert.deepEqual(state.cancels,['batch_1']);
});

async function legacyLarge(t) {
  const env = fixture(t);
  const { state, open, saved, replaceReceipt } = env;
  const first = open();
  const job = await first.create(100);
  const indices = Array.from({length:100}, (_, i) => i);
  state.bytes = 176123;
  state.sizes = new Map([[pathFor(0), 176135]]);
  first.attach();
  await first.until(() => job.sheets.length === 100);
  first.detach();
  const requestId = randomUUID();
  const sheets = saved(job.id).sheets.map((s, i) => ({...s, weight: i < 60 ? 3174 : 3175}));
  replaceReceipt(job.id, { state:'failed', error:'暂未查到上次提交的分组', submitted:100, added:0, sheets,
    batchId:'batch_1', reading:{cursor:0,guide:'',breaks:[],single:true},
    pending:[{indices, requestId, session:'', unlisted:true}] });
  state.creates.push({name:'original', batchId:'batch_1'});
  state.posts.push({batchId:'batch_1', requestId, indices, number:1, accepted:false});
  const q = open();
  q.attach();
  const row = q.jobs.list()[0];
  assert.equal(q.jobs.canReplaceEmpty(row), true);
  return {...env, q, job:row, indices, requestId};
}

test('100-page repair verifies the empty old batch is sealed before transferring exactly one JSONL line', async t => {
  const { state, q, job, requestId, open, saved, indices } = await legacyLarge(t);
  state.statusHook = () => ({total:0, pending:0, cancelled:0, stopped:state.cancels.length === 1});
  q.jobs.retryAbsent(job.id, requestId);
  await q.until(() => !!saved(job.id).fileBatch);
  q.detach();
  assert.deepEqual(state.lookups, [{batchId:'batch_1',requestId}]);
  assert.deepEqual(state.polls, ['batch_1','batch_1']);
  assert.deepEqual(state.cancels, ['batch_1']);
  assert.equal(state.creates.length, 1);
  assert.equal(state.uploads.length, 1);
  assert.equal(state.uploads[0].requestId, requestId);
  assert.equal(saved(job.id).submitted, 100);
  assert.equal(saved(job.id).pending.length, 1);
  assert.doesNotMatch(JSON.stringify(saved(job.id)), /base64|xai-mock|data:image/);
  state.statusHook = () => ({total:0,pending:0,cancelled:0,expiresAt:state.expiry});
  const next = open();
  next.attach();
  await next.until(() => state.polls.includes('batch_2'));
  assert.equal(next.fineCreating(next.jobs.list()[0]), false);
  assert.match(saved(job.id).phase, /导入文件/);
  assert.equal(saved(job.id).batchId, 'batch_2');
  assert.equal(saved(job.id).pending[0].session, 'batch_2');
  assert.deepEqual(state.deletes, []);
  state.statusHook = undefined;
  state.results.set(2, done(...indices));
  await next.until(() => saved(job.id).state === 'done');
  assert.equal(state.creates.length, 2);
  assert.deepEqual(state.deletes, ['file_0']);
  assert.equal(state.hosted.length, 0);
  assert.equal(state.uploads.length, 1);
  assert.equal(state.posts.filter(p => p.accepted).length, 1);
  assert.equal(saved(job.id).completed, 100);
});

test('a delayed 100-page acknowledgement blocks batch replacement and pays only for the original request', async t => {
  const { state, q, job, requestId, indices } = await legacyLarge(t);
  state.posts[0].accepted = true;
  state.results.set(1, done(...indices));
  q.jobs.retryAbsent(job.id, requestId);
  await q.until(() => job.state === 'done');
  assert.deepEqual(state.cancels, []);
  assert.deepEqual(state.uploads, []);
  assert.equal(state.creates.length, 1);
});

test('an ambiguous cancellation or a nonzero count blocks the alternative batch, even on restart', async t => {
  for (const mode of ['lost','not-sealed','nonempty','late']) {
    const { state, q, job, requestId, open } = await legacyLarge(t);
    if (mode === 'lost') state.cancelError = lost();
    state.statusHook = () => ({
      total: mode === 'nonempty' || (mode === 'late' && state.cancels.length > 0) ? 1 : 0,
      pending:0, cancelled:0, stopped:mode === 'late' && state.cancels.length > 0
    });
    q.jobs.retryAbsent(job.id, requestId);
    await q.until(() => job.state === 'failed');
    q.detach();
    assert.equal(job.batchId, 'batch_1');
    assert.equal(job.pending[0].requestId, requestId);
    assert.equal(state.cancels.length, mode === 'nonempty' ? 0 : 1);
    const next = open();
    next.attach();
    assert.equal(next.jobs.list()[0].state, 'failed');
    assert.equal(next.timers.size, 0);
    assert.deepEqual(state.uploads, []);
    assert.equal(state.creates.length, 1);
  }
});

test('a lost file-create receipt survives process death and never triggers a second upload or create', async t => {
  const { state, open, saved } = fixture(t);
  state.bytes = 7000000;
  const q = open();
  const job = await q.create(2);
  state.loseFileReceipt = true;
  q.attach();
  await q.until(() => job.state === 'failed');
  q.detach();
  assert.equal(saved(job.id).fileBatch.creating, true);
  assert.equal(saved(job.id).batchId, '');
  state.hidden = true;
  const next = open();
  const row = next.jobs.list()[0];
  next.attach();
  next.jobs.resume(job.id);
  await next.until(() => row.state === 'failed');
  assert.match(row.error, /重试仅核对/);
  state.hidden = false;
  state.results.set(1, done(0,1));
  next.jobs.resume(job.id);
  await next.until(() => row.state === 'done');
  assert.equal(state.creates.length, 1);
  assert.equal(state.uploads.length, 1);
  assert.deepEqual(state.finds, ['file_0','file_0']);
  assert.deepEqual(state.deletes, ['file_0']);
});

test('a rejected file-create can reuse the upload, but a failed import never automatically resubmits', async t => {
  const { state, open, saved } = fixture(t);
  state.bytes = 7000000;
  const q = open();
  const job = await q.create(2);
  state.fileCreateError = new Error('bad request');
  q.attach();
  await q.until(() => job.state === 'failed');
  assert.equal(saved(job.id).fileBatch.creating, false);
  assert.equal(state.uploads.length, 1);
  assert.deepEqual(state.creates, []);
  state.fileCreateError = undefined;
  state.statusHook = () => ({ total:0, pending:0, cancelled:0, stopped:true, failedFile:true });
  q.jobs.resume(job.id);
  await q.until(() => job.state === 'failed');
  assert.match(job.error, /未导入整本/);
  assert.equal(job.submitted, 0);
  assert.equal(state.uploads.length, 1);
  assert.equal(state.creates.length, 1);
  assert.deepEqual(state.deletes, ['file_0']);
  assert.equal(state.hosted.length, 0);
  assert.equal(job.route, 'files');
});

test('a stop between the file upload and batch creation deletes the temporary file without creating a batch', async t => {
  const { state, open, saved } = fixture(t);
  state.bytes = 7000000;
  const q = open();
  const job = await q.create(2);
  q.attach();
  await q.until(() => !!saved(job.id).fileBatch);
  q.jobs.stop(job.id);
  await q.until(() => job.state === 'cancelled');
  assert.deepEqual(state.deletes,['file_0']);
  assert.deepEqual(state.creates,[]);
});

test('an acknowledged single job keeps the same remote IDs through transient status and result GET failures', async t => {
  const { state, saved, open } = fixture(t);
  const q = open();
  const job = await q.create(2);
  const transient = () => Object.assign(new Error('status offline'), { name: 'FineLookupTransient' });
  state.statusError = transient();
  q.attach();
  await q.until(() => job.lookupRetries === 1);
  const id = saved(job.id).pending[0].requestId;
  assert.equal(job.state, 'active');
  assert.equal(job.cloud, undefined);
  state.statusError = undefined;
  await q.until(() => !!job.cloud);
  assert.equal(job.lookupRetries, 0);
  assert.equal(saved(job.id).cloud.total, 1);
  assert.equal(job.cloud.pending, 1);
  assert.ok(job.cloud.checkedAt > 0);
  state.results.set(1, done(0, 1));
  state.readError = transient();
  await q.until(() => job.lookupRetries === 1);
  state.readError = undefined;
  state.changeAnswers = () => [];
  await q.until(() => job.lookupRetries === 2);
  assert.equal(job.cloud.pending, 0);
  state.changeAnswers = undefined;
  await q.until(() => job.state === 'done');
  assert.equal(job.completed, 2);
  assert.equal(state.creates.length, 1);
  assert.equal(state.posts.length, 1);
  assert.equal(state.posts[0].requestId, id);
  assert.equal(job.usd, .0000123456);
});

test('missing publication stops after three GET retries, never recreates or resends, and a manual read still works', async t => {
  const { state, open } = fixture(t);
  const q = open();
  const job = await q.create(2);
  state.results.set(1, done(0,1));
  state.changeAnswers = () => [];
  q.attach();
  await q.until(() => job.state === 'failed');
  assert.equal(state.reads.length, 4);
  assert.match(job.error, /尚未完整发布/);
  assert.equal(q.jobs.canResubmit(job), false);
  state.changeAnswers = undefined;
  q.jobs.resume(job.id);
  await q.until(() => job.state === 'done');
  assert.equal(state.reads.length, 5);
  assert.equal(state.posts.length, 1);
});

test('stale or expired batches cannot silently remain stuck, including an inconsistent zero remote count', async t => {
  for (const expired of [false,true]) {
    const { state, open } = fixture(t);
    const q = open();
    const job = await q.create(2);
    state.statusHook = () => ({ total:0, pending:0, cancelled:0, expiresAt: expired ? Date.now()-1 : state.expiry });
    q.attach();
    await q.until(() => job.state === 'failed');
    assert.equal(state.polls.length, expired ? 1 : 4);
    assert.match(job.error, expired ? /已到期/ : /总数尚未同步/);
    assert.equal(state.posts.length, 1);
    assert.equal(job.pending.length, 1);
  }
});

test('a 100 MB gallery posts exactly one ordered Files request and deletes originals after collection', async t => {
  const {state, open, saved} = fixture(t);
  state.bytes = 10000000;
  const q = open();
  const job = await q.create(10, 7, undefined, 'e', 'grok-4.3', false, true, 1000000);
  q.attach();
  await q.until(() => job.added === 1);
  const pages = Array.from({length:10},(_,i)=>i);
  assert.equal(job.route,'files');
  assert.equal(state.uploads.length,0);
  assert.equal(state.hosted.length,10);
  assert.deepEqual(state.published, pages);
  assert.deepEqual(state.removed,[]);
  assert.deepEqual(state.posts[0].indices,pages);
  assert.equal(state.posts[0].model, 'grok-4.3');
  assert.deepEqual(state.posts[0].refs,[]);
  assert.equal(state.posts[0].guide, undefined);
  assert.equal(state.posts.length,1);
  assert.equal(state.thumbnails.length,0);
  assert.ok(state.hosted.every(r=>new Uint8Array(r.data).every(v=>!v)));
  assert.doesNotMatch(JSON.stringify(saved(job.id)),/sampletoken|data:image|files-cdn|xai-mock|download\//);
  q.detach();
  const reader = open();
  state.missing = true;
  state.results.set(1,done(...pages));
  reader.attach();
  await reader.until(()=>saved(job.id).state === 'failed');
  assert.equal(saved(job.id).completed,10);
  assert.equal(state.removed.length,10);
  state.missing = false;
  reader.jobs.resume(job.id);
  await reader.until(()=>saved(job.id).state === 'done');
  assert.equal(state.posts.length,1);
  assert.equal(state.removed.length,10);
  assert.ok(saved(job.id).sheets.every(page=>!page.asset));
  assert.equal(saved(job.id).tokens,100);
});

test('file publication requires explicit consent even after a restart and a private confirmation',async t=>{
  const {state, open, saved} = fixture(t);
  state.bytes=20000000;
  const q=open();
  const job=await q.create(1,7,undefined,'e',undefined,false,false);
  q.attach();
  await q.until(()=>job.state==='failed');
  assert.match(job.error,/公开链接/);
  assert.equal(job.route,'files');
  q.detach();
  const next=open();
  next.attach();
  next.jobs.resume(job.id);
  await next.until(()=>saved(job.id).state==='failed');
  assert.deepEqual(state.hosted,[]);
  next.jobs.resume(job.id,true);
  await next.until(()=>state.posts.length===1);
  assert.equal(state.hosted.length,1);
  assert.equal(saved(job.id).allowFiles,true);
});

test('a failed publish resumes the exact private ID and only uploads missing pages',async t=>{
  const {state,open,saved} = fixture(t);
  state.bytes=5000000;
  state.publishHook = i => { if(i===1) throw Error('断网'); };
  const first = open();
  const job = await first.create(4);
  first.attach();
  await first.until(()=>job.state==='failed');
  assert.equal(state.posts.length,0);
  assert.equal(state.hosted.length,2);
  assert.equal(saved(job.id).sheets[1].asset.id,state.hosted[1].id);
  assert.doesNotMatch(JSON.stringify(saved(job.id)),/sampletoken|files-cdn/);
  first.detach();
  state.publishHook=undefined;
  const next = open();
  next.attach();
  next.jobs.resume(job.id);
  await next.until(()=>state.posts.length===1);
  assert.deepEqual(state.hosted.map(x=>x.index), [0,1,2,3]);
  assert.deepEqual(state.published,[0,1,0,1,2,3]);
  assert.equal(state.posts[0].images.length,4);
  assert.equal(state.posts.length,1);
});

test('expired links refresh only unsubmitted originals, and stop before batch creation cleans up',async t=>{
  const {state,open} = fixture(t);
  state.bytes=9000000;
  const q=open();
  const job=await q.create(3);
  state.publishHook=(index,id)=>{
    if(id==='file_image_0') throw Object.assign(Error('过期'),{name:'FineImageExpired'});
    if(index===1) q.jobs.pause(job.id);
  };
  q.attach();
  await q.until(()=>job.state==='paused');
  assert.deepEqual(state.hosted.map(row=>row.index),[0,0,1]);
  assert.deepEqual(state.removed,['file_image_0']);
  q.jobs.stop(job.id);
  await q.until(()=>job.state==='cancelled');
  assert.deepEqual(state.removed,['file_image_0','file_image_1','file_image_2']);
  assert.deepEqual(state.creates,[]);
});

test('a missing Batch add receipt is reconciled without uploading any page or generating a new link',async t=>{
  const {state, open} = fixture(t);
  state.bytes=3000000;
  state.reject=lost();
  const q=open();
  const job=await q.create(8);
  q.attach();
  await q.until(()=>job.state==='failed');
  assert.equal(state.published.length,8);
  state.reject=undefined;
  q.jobs.resume(job.id);
  await q.until(()=>job.added===1);
  assert.equal(state.hosted.length,8);
  assert.equal(state.published.length,8);
  assert.equal(state.posts.length,1);
  assert.equal(state.lookups.length,1);
});

test('the link ceiling starts another batch only after results free the first set of URLs',async t=>{
  const {state,open,saved}=fixture(t);
  state.bytes=9000000;
  state.weight=190000;
  state.linkLimit=4;
  const q=open();
  const job=await q.create(6);
  q.attach();
  await q.until(()=>job.waitingWave);
  assert.equal(q.fineCreating(job),false);
  assert.equal(state.hosted.length,4);
  assert.equal(state.creates.length,1);
  q.detach();
  state.results.set(1,done(0,1));
  state.results.set(2,done(2,3));
  const next=open();
  next.attach();
  await next.until(()=>state.posts.length===3);
  assert.equal(state.creates.length,2);
  assert.deepEqual(state.removed.sort(),state.hosted.slice(0,4).map(r=>r.id).sort());
  assert.equal(saved(job.id).waitingWave,false);
  assert.equal(saved(job.id).completed,4);
  state.results.set(3,done(4,5));
  await next.until(()=>saved(job.id).state==='done');
  assert.equal(saved(job.id).tokens,300);
  assert.equal(state.removed.length,6);
});

test('selected model context can keep a 600k token book together even when it needs image URLs',async t=>{
  const {state,open}=fixture(t);
  state.bytes=5000000;
  state.weight=100000;
  const q=open();
  const job=await q.create(6,7,undefined,'e','grok-4.3',false,true,1000000);
  q.attach();
  await q.until(()=>job.submitted===6);
  assert.equal(state.posts.length,1);
  assert.equal(state.posts[0].model,'grok-4.3');
  assert.equal(state.hosted.length,6);
});

test('paused wave frees completed files, keeps pending links and continues after reopening', async t => {
  const {state, open, saved} = fixture(t);
  state.bytes = 9000000;
  state.weight = 190000;
  state.linkLimit = 4;
  const q = open();
  const job = await q.create(6);
  q.attach();
  await q.until(() => job.waitingWave);
  q.jobs.pause(job.id);
  state.results.set(1, done(0,1));
  await q.until(() => state.removed.length === 2);
  assert.deepEqual(state.removed, ['file_image_0','file_image_1']);
  assert.ok(saved(job.id).sheets[2].asset);
  state.results.set(2, done(2,3));
  await q.until(() => !job.pending.length);
  assert.equal(state.removed.length, 4);
  assert.equal(state.posts.length, 2);
  q.detach();
  const next = open();
  next.attach();
  next.jobs.resume(job.id);
  await next.until(() => state.posts.length === 3);
  assert.deepEqual(state.posts[2].indices, [4,5]);
  assert.equal(state.creates.length, 2);
  assert.equal(state.removed.length, 4);
});
