import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../entry/src/main/ets/reader/translation/FineReplyView.ets', import.meta.url), 'utf8');
const functions = source.slice(source.indexOf('const REPLY_CHUNK'), source.indexOf('@Component'));
const logic = source.slice(source.indexOf('  @Prop'), source.indexOf('  @Builder'))
  .replace(/@\w+(\('[^']*'\))?\s*/g, '');
const script = new vm.Script(stripTypeScriptTypes(functions + '\nnew class { ' + logic + ' }'));
const tick = () => new Promise(resolve => setImmediate(resolve));

test('overview and refusal replies are stored separately, labeled and removed with their own task', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'eh-overview-reply-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = readFileSync(new URL('../entry/src/main/ets/reader/translation/FineReplies.ets', import.meta.url), 'utf8')
    .replace(/^import .+;$/gm, '').replace(/^export /gm, '');
  const { storeFineReply, loadFineReply, removeFineReplies } = vm.runInNewContext(stripTypeScriptTypes(
    store + '\n;({ storeFineReply, loadFineReply, removeFineReplies })'), {
    util: { TextEncoder: class { encodeInto(s) { return new TextEncoder().encode(s); } } },
    fileIo: {
      OpenMode: { CREATE: fs.constants.O_CREAT, TRUNC: fs.constants.O_TRUNC,
        WRITE_ONLY: fs.constants.O_WRONLY, NOFOLLOW: fs.constants.O_NOFOLLOW },
      open: async (path, mode) => ({ fd: fs.openSync(path, mode) }),
      close: async file => fs.closeSync(file.fd),
      write: async (fd, bytes, options) => fs.writeSync(fd, new Uint8Array(bytes), 0, options.length),
      fsync: async fd => fs.fsyncSync(fd),
      lstat: fs.promises.lstat, readText: path => fs.promises.readFile(path, 'utf8'),
      renameSync: fs.renameSync, listFileSync: fs.readdirSync, unlinkSync: fs.unlinkSync
    }
  });
  const job = { id: 'a'.repeat(36) };
  const other = { id: 'b'.repeat(36) };
  const body = '  {"name":"主角"}\n';
  await storeFineReply(root, job, 'shared', 'output_text', '译文', () => true);
  await storeFineReply(root, job, 'shared', 'overview_refusal', '拒绝预读', () => true);
  await storeFineReply(root, job, 'shared', 'overview', body, () => true);
  await storeFineReply(root, job, 'shared', 'overview', body, () => true);
  await storeFineReply(root, other, 'shared', 'overview', body, () => true);
  await assert.rejects(storeFineReply(root, job, 'invalid', 'overview_bad', body, () => true), /编号无效/);
  await assert.rejects(storeFineReply(root, job, 'interrupted', 'overview', body, () => false), /原始回复保存失败/);
  assert.equal(job.replies.length, 3);
  const { view } = fixture(job.replies, (_id, entry) => loadFineReply(root, job.id, entry));
  await view.load(0);
  assert.equal(view.kind, '旧版作品资料');
  assert.equal(view.chunk, body);
  await view.load(1);
  assert.equal(view.kind, '旧版拒绝说明');
  assert.equal(view.chunk, '拒绝预读');
  await view.load(2);
  assert.equal(view.kind, '模型回复');
  assert.equal(view.chunk, '译文');
  fs.writeFileSync(join(root, job.id + '.partial.overview.reply.tmp'), 'unfinished');
  removeFineReplies(root, job.id);
  assert.deepEqual(fs.readdirSync(root), [other.id + '.shared.overview.reply']);
});

function reply(id, kind, body) {
  return { requestId: id, kind, length: body.length, created: new Date(2026, 11, 30, 8, 9, 3).getTime() };
}

function fixture(replies, read) {
  const jobs = [{ id: 'book', replies }];
  const calls = [], scrolls = [];
  const fineJobs = {
    list: () => jobs.slice(),
    readReply: async (id, entry) => {
      calls.push([id, entry.requestId, entry.kind]);
      return read(id, entry);
    }
  };
  const view = script.runInNewContext({
    fineJobs, Edge: { Top: 'top' },
    Scroller: class { scrollEdge(edge) { scrolls.push(edge); } }
  });
  view.jobId = 'book';
  view.aboutToAppear();
  return { view, calls, jobs, scrolls };
}

test('old or removed jobs show an empty state and never fetch reply files', async () => {
  const { view, calls, jobs } = fixture(undefined);
  assert.equal(view.hint, '此任务没有保存的原始回复');
  assert.equal(view.count, 0);
  jobs.pop();
  view.historyChanged();
  await tick();
  assert.deepEqual(calls, []);
  assert.equal(view.body, '');
  assert.equal(view.chunk, '');
});

test('newest reply loads first, earlier records and artifacts are read only when selected', async () => {
  const replies = [reply('new', 'artifact', '文件'), reply('new', 'output_text', '正文'), reply('old', 'refusal', '拒绝')];
  const text = { artifact: '文件', output_text: '正文', refusal: '拒绝' };
  const { view, calls } = fixture(replies, (_, r) => text[r.kind]);
  await tick();
  assert.deepEqual(calls, [['book', 'new', 'artifact']]);
  assert.equal(view.time, '2026/12/30 08:09:03');
  assert.equal(view.kind, '结果文件');
  assert.equal(view.chunk, '文件');
  await view.load(1);
  assert.equal(view.kind, '模型回复');
  assert.equal(view.chunk, '正文');
  await view.load(2);
  assert.equal(view.kind, '拒绝说明');
  assert.equal(view.chunk, '拒绝');
  await view.load(3);
  await view.load(-1);
  assert.equal(calls.length, 3);
  await view.load(0);
  assert.equal(view.chunk, '文件');
});

test('large unformatted replies can jump between bounded segments without losing any code units', async () => {
  const raw = '空'.repeat(6143) + '📖' + '字'.repeat(6142) + '\r\n' + ' 🐈\u0000\\n\n'.repeat(18000) + '  ';
  const { view, calls, scrolls } = fixture([reply('first', 'output_text', raw)], () => raw);
  await tick();
  assert.ok(view.parts > 10);
  assert.equal(view.chunk, raw.slice(0, 6143));
  view.showPart(view.parts - 1);
  assert.ok(view.chunk.endsWith('  '));
  const result = [];
  for (let i = 0; i < view.parts; i++) {
    view.showPart(i);
    assert.equal(view.part, i);
    assert.ok(view.chunk.length <= 6145);
    assert.doesNotMatch(view.chunk, /[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]|\r$/);
    result.push(view.chunk);
  }
  assert.equal(result.join(''), raw);
  for (const index of [-1, 0.5, view.parts, NaN]) view.showPart(index);
  assert.equal(view.part, view.parts - 1);
  assert.equal(calls.length, 1);
  assert.ok(scrolls.every(edge => edge === 'top'));
});

test('queue updates preserve the current record and section, including when a retry prepends a new reply', async () => {
  const raw = '字'.repeat(7000);
  const { view, calls, jobs } = fixture([reply('a', 'output_text', raw)], () => raw);
  await tick();
  view.showPart(1);
  jobs[0].replies.unshift(reply('b', 'output_text', 'new'));
  view.historyChanged();
  view.historyChanged();
  assert.equal(view.count, 2);
  assert.equal(view.index, 1);
  assert.equal(view.part, 1);
  assert.equal(calls.length, 1);
  jobs.pop();
  view.historyChanged();
  assert.equal(view.body, '');
  assert.equal(view.chunk, '');
  assert.equal(view.count, 0);
});

test('late reads cannot replace another reply, another job or a dismissed sheet', async () => {
  const pending = [];
  const { view, jobs } = fixture([reply('a', 'artifact', 'A'), reply('b', 'output_text', 'B')],
    () => new Promise((resolve, reject) => pending.push({ resolve, reject })));
  const next = view.load(1);
  pending[1].resolve('B');
  await next;
  pending[0].resolve('A');
  await tick();
  assert.equal(view.chunk, 'B');
  const stale = view.load(0);
  jobs.push({ id: 'other', replies: [reply('c', 'refusal', 'C')] });
  view.jobId = 'other';
  view.jobChanged();
  pending[3].resolve('C');
  pending[2].reject(new Error('private'));
  await stale;
  await tick();
  assert.equal(view.chunk, 'C');
  assert.equal(view.failed, false);
  const closing = view.load(0);
  view.aboutToDisappear();
  pending[4].resolve('C');
  await closing;
  assert.equal(view.body, '');
  assert.equal(view.chunk, '');
  assert.equal(view.replies.length, 0);
});

test('errors are redacted, incomplete content is withheld and the user can retry', async () => {
  let attempt = 0;
  const { view } = fixture([reply('private-id', 'output_text', '有效')], () => {
    if (++attempt === 1) throw new Error('private-id /private/gallery');
    return attempt === 2 ? '短' : '有效';
  });
  await tick();
  assert.equal(view.failed, true);
  assert.doesNotMatch(view.hint, /private/);
  await view.load(0);
  assert.equal(view.failed, true);
  assert.equal(view.chunk, '');
  await view.load(0);
  assert.equal(view.failed, false);
  assert.equal(view.chunk, '有效');
});

test('the sheet only renders selectable plain text and does not copy automatically or show internal IDs', () => {
  const ui = source.slice(source.indexOf('  @Builder'));
  assert.match(ui, /Text\('原始回复'\)/);
  assert.doesNotMatch(source, /previewText|this\.preview|识别文字/);
  assert.match(ui, /Text\(this\.chunk\)[^;]*copyOption\(CopyOptions\.LocalDevice\)/);
  assert.match(ui, /this\.onClose\(\)/);
  assert.doesNotMatch(ui, /requestId|this\.jobId|this\.body|RichText|Web\(/);
  assert.doesNotMatch(source, /pasteboard|clipboard|@State private body/);
});
