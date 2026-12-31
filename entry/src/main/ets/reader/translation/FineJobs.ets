import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { LocalGalleryRecord } from '../../models/LocalModels';
import { readFineKey } from './FineKey';
import { fineImageGroups, fineImageInputs, fineNeedsFiles, FINE_LINK_LIMIT } from './FineFiles';
import { FineReference, fineRequest, fineDecode } from './FineApi';
import { BatchAnswer, batchCreate, batchAdd, batchContains, batchStatus, batchResults, batchCancel,
  uploadBatchFile, createFileBatch, findFileBatch, deleteBatchFile } from './FineBatchApi';
import { fineImageContext } from './FineText';
import { fineCreating, fineLettering, FineJob, FineBatch, FineReply, fineReceive, fineNext } from './FinePlan';
import { letterFinePages } from './FineLettering';
import { removeFineLayers } from './FineLayers';
import { fineHostedImages, releaseFineImages } from './FineHosted';
import { finePageWeight } from './FineThumbnails';
import { fineReferences } from './FineReferences';
import { storeFineReply, loadFineReply, removeFineReplies } from './FineReplies';
import { FineHost, finePaths, fineSources } from './FineSource';

export async function fineKeyId(key: string): Promise<string> {
  const hash = cryptoFramework.createMd('SHA256');
  await hash.update({ data: new util.TextEncoder().encodeInto(key) });
  return new util.Base64Helper().encodeToString((await hash.digest()).data);
}

function publish(reader: boolean = false): void {
  AppStorage.setOrCreate('fine_progress', (AppStorage.get<number>('fine_progress') || 0) + 1);
  if (reader) AppStorage.setOrCreate('fine_revision', (AppStorage.get<number>('fine_revision') || 0) + 1);
}

function closed(job: FineJob): boolean {
  return job.state === 'done' || job.state === 'cancelled';
}

const STORAGE_ERROR: string = '精翻任务无法保存，请检查设备存储空间';

// Local transport choice, not a Grok model limit. 12 MiB expands to 16 MiB
// before adding the schema and page labels. JSONL batches are sealed, so
// only use them when a single request covers all remaining pages.
function useFileBatch(job: FineJob, indices: number[]): boolean {
  if (job.route === 'files' || job.groupLimit || job.added || job.fileBatch || !indices.length) return false;
  return indices.reduce((sum: number, i: number) => sum + (job.sheets[i]?.bytes ?? 0), 0) >= 12 * 1024 * 1024;
}

// One foreground worker serves all reader windows. The cloud session is independent
// of this process. No client connection needs to survive once the session exists.
class FineJobs {
  private root: string = '';
  private filesDir: string = '';
  private nextCheck: Map<string, number> = new Map();
  private jobs: FineJob[] = [];
  // Single-use consent to retry a missing request is never restored after a restart.
  private retryMissing: Set<string> = new Set();
  private verifyReadKey: Set<string> = new Set();
  private hosts: FineHost[] = [];
  // Hidden windows may finish local work while the OS still schedules us.
  // They never initiate a network request or new paid work.
  private hidden: FineHost[] = [];
  private writer?: FineJob;
  private writerVersion: number = 0;
  private running: boolean = false;
  private timer: number = -1;
  private wake: boolean = false;

  load(filesDir: string): void {
    if (!filesDir || this.root) return;
    const root = filesDir + '/grok-batch-translations';
    try {
      if (!fileIo.accessSync(root)) fileIo.mkdirSync(root);
      const names = fileIo.listFileSync(root);
      for (const name of names) {
        if (!/^[a-f0-9-]{36}\.json$/i.test(name)) continue;
        try {
          const job = JSON.parse(fileIo.readTextSync(root + '/' + name)) as FineJob;
          if (!job || job.provider !== 'grok-batch' || name !== job.id + '.json' || !job.record || !Array.isArray(job.sheets) ||
            !Array.isArray(job.pending) || !Number.isSafeInteger(job.record.pages) || job.record.pages < 1 ||
            (job.sheets.length !== job.record.pages && job.sheets.length !== 0)) continue;
          // Only this format has durable page layers. Leave earlier receipts
          // untouched and never silently reopen an old billable submission.
          const count = job.lettered;
          if (count === undefined || !Number.isSafeInteger(count) || count < 0 || count > job.record.pages ||
            (job.state === 'done' && (count !== job.record.pages || job.completed !== count))) continue;
          // A crash while cleaning up a rejected turn must not retry its pages.
          if (job.state === 'active' && job.error) job.state = 'failed';
          this.jobs.push(job);
        } catch (_) {
          // Leave a damaged receipt alone. Never infer that it is safe to resubmit.
        }
      }
      this.jobs.sort((a: FineJob, b: FineJob) => b.created - a.created);
      this.root = root;
      this.filesDir = filesDir;
      publish(true);
    } catch (_) {}
  }

  attach(host: FineHost): void {
    this.detach(host);
    this.hosts.push(host);
    this.refresh();
  }

  hide(host: FineHost): void {
    this.detach(host);
    this.hidden.push(host);
    this.startLettering();
  }

  detach(host: FineHost): void {
    this.hidden = this.hidden.filter((item: FineHost) => item !== host);
    this.hosts = this.hosts.filter((item: FineHost) => item !== host);
    if (!this.hosts.length && this.timer >= 0) {
      clearTimeout(this.timer);
      this.timer = -1;
    }
  }

  list(): FineJob[] { return this.jobs.slice(); }

  async readReply(id: string, reply: FineReply): Promise<string> {
    const job = this.jobs.find((row: FineJob) => row.id === id);
    const saved = job?.replies?.find((row: FineReply) =>
      row.requestId === reply.requestId && row.kind === reply.kind);
    if (!job || !saved) throw new Error('本机没有这条原始回复');
    const text = await loadFineReply(this.root, id, saved);
    if (!this.jobs.includes(job)) throw new Error('精翻任务已移除');
    return text;
  }

  latest(site: string, gid: number, token: string): FineJob | undefined {
    return this.jobs.find((job: FineJob) => job.state === 'done' && job.record.gid === gid &&
      job.record.site === site && job.record.token === token);
  }

  busy(site: string, gid: number): boolean {
    return this.jobs.some((job: FineJob) => job.provider === 'grok-batch' && !closed(job) && job.record.site === site &&
      (job.record.gid === gid || job.origin === gid));
  }

  private save(job: FineJob, reader: boolean = false): void {
    const path = this.root + '/' + job.id + '.json';
    const temp = path + '.tmp';
    try {
      const bytes = new util.TextEncoder().encodeInto(JSON.stringify(job));
      const file = fileIo.openSync(temp, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
      try {
        if (fileIo.writeSync(file.fd, bytes.buffer) !== bytes.byteLength) throw new Error();
        fileIo.fsyncSync(file.fd);
      } finally {
        fileIo.closeSync(file.fd);
      }
      fileIo.renameSync(temp, path);
    } catch (_) {
      try { fileIo.unlinkSync(temp); } catch (_) {}
      throw new Error(STORAGE_ERROR);
    }
    publish(reader);
  }

  create(record: LocalGalleryRecord, background: string, fingerprint: string, origin: number, base?: FineJob,
    model: string = 'grok-4.7', onlyReuse: boolean = false, allowFiles: boolean = false, context?: number): string {
    if (!this.root) throw new Error(STORAGE_ERROR);
    if (this.busy(record.site, record.gid) || this.busy(record.site, origin)) throw new Error('此画廊已有精翻任务');
    if (!Number.isSafeInteger(record.pages) || record.pages < 1) throw new Error('画廊页数无效');
    const job: FineJob = {
      id: util.generateRandomUUID(), record, origin, background, fingerprint, created: Date.now(), state: 'active',
      phase: '准备画廊', percent: 0, error: '', sheets: [], pending: [], provider: 'grok-batch', model, tokens: 0, usd: -1, missingCost: false,
      onlyReuse, allowFiles, context,
      reused: 0, completed: 0, lettered: 0, submitted: 0, base: base?.id || '', enabled: true
    };
    this.save(job);
    this.jobs.unshift(job);
    publish(true);
    this.refresh();
    return job.id;
  }

  setEnabled(job: FineJob, enabled: boolean): void {
    const old = job.enabled;
    job.enabled = enabled;
    try { this.save(job, true); } catch (_) {
      job.enabled = old;
      throw new Error(STORAGE_ERROR);
    }
  }

  private change(job: FineJob, state: string): void {
    if (job.provider !== 'grok-batch') return;
    // A quick pause + resume must not let a cancelled page publish late.
    if (this.writer === job) this.writerVersion++;
    this.nextCheck.delete(job.id);
    job.state = state;
    job.lookupRetries = 0;
    if (state === 'active') {
      job.phase = '正在继续';
      if (!fineLettering(job) && !job.pending.length && job.added && !job.waitingWave) this.resetBatch(job);
    }
    job.error = '';
    try { this.save(job, true); } catch (_) {
      job.state = 'failed';
      job.error = STORAGE_ERROR;
      publish(true);
    }
    this.refresh();
  }

  pause(id: string): void {
    const job = this.jobs.find((j: FineJob) => j.id === id);
    if (job && job.state === 'active' && !job.error) this.change(job, 'paused');
  }

  resume(id: string, allowFiles: boolean = false): void {
    const job = this.jobs.find((j: FineJob) => j.id === id);
    if (job && (job.state === 'paused' || job.state === 'failed')) {
      if (allowFiles && job.route === 'files') job.allowFiles = true;
      this.change(job, 'active');
    }
  }

  private readOnlyBatch(job: FineJob): boolean {
    return job.provider === 'grok-batch' && !!job.batchId && !job.fileBatch &&
      job.submitted + job.reused === job.record.pages && job.pending.length > 0 &&
      job.pending.every((group: FineBatch) => group.session === job.batchId) &&
      job.sheets.length === job.record.pages && fineNext(job).length === 0;
  }

  canRecoverRead(job: FineJob): boolean {
    return job.state === 'failed' && job.error.includes('API Key') && this.readOnlyBatch(job);
  }

  recoverRead(id: string): void {
    const job = this.jobs.find((row: FineJob) => row.id === id);
    if (!job || !this.canRecoverRead(job)) return;
    this.verifyReadKey.add(id);
    this.change(job, 'active');
    if (job.error) this.verifyReadKey.delete(id);
  }

  retryAbsent(id: string, requestId: string, allowFiles: boolean = false): void {
    const job = this.jobs.find((row: FineJob) => row.id === id);
    if (!job || job.fileBatch || job.state !== 'failed' || !job.pending.some((row: FineBatch) =>
      row.requestId === requestId && !row.session && row.unlisted)) return;
    if (allowFiles && job.route === 'files') job.allowFiles = true;
    this.retryMissing.add(requestId);
    this.change(job, 'active');
    if (job.error) this.retryMissing.delete(requestId);
  }

  canReplaceEmpty(job: FineJob): boolean {
    const group = job.pending[0];
    return !!job.batchId && job.pending.length === 1 && !group.session && !!group.unlisted &&
      job.submitted === group.indices.length && job.submitted + job.reused === job.record.pages &&
      useFileBatch(job, group.indices);
  }

  // Only a known completed turn with unusable output is eligible. An ambiguous
  // POST, an in-progress session or a network error must never unlock this path.
  canResubmit(job: FineJob): boolean {
    return job.provider === 'grok-batch' && job.state === 'failed' && !!job.error && !!job.pending.length &&
      job.pending.every((batch: FineBatch) => !!batch.session && batch.tokens !== undefined && batch.usd !== undefined);
  }

  private resetBatch(job: FineJob): void {
    job.batchId = '';
    job.waitingWave = false;
    job.readFingerprint = undefined;
    this.verifyReadKey.delete(job.id);
    job.fileBatch = undefined;
    job.cloud = undefined;
    job.lookupRetries = 0;
    job.expiresAt = 0;
    job.added = 0;
    job.cancelRequested = false;
  }

  resubmit(id: string, allowFiles: boolean = false): void {
    const job = this.jobs.find((row: FineJob) => row.id === id);
    if (!job || !this.canResubmit(job)) return;
    if (allowFiles && job.route === 'files') job.allowFiles = true;
    const batches = job.pending.slice();
    const tokens = job.tokens;
    const usd = job.usd;
    const missing = job.missingCost;
    const submitted = job.submitted;
    const batchId = job.batchId;
    const expiresAt = job.expiresAt;
    const added = job.added;
    this.resetBatch(job);
    for (const batch of batches) {
      fineReceive(job, batch, {
        state: 'failed', pages: [], error: job.error, tokens: batch.tokens ?? 0, usd: batch.usd ?? -1
      });
    }
    job.state = 'active';
    job.phase = '正在准备重新提交';
    job.percent = 0;
    job.error = '';
    try {
      this.save(job, true);
    } catch (_) {
      job.pending = batches;
      job.batchId = batchId;
      job.expiresAt = expiresAt;
      job.added = added;
      job.tokens = tokens;
      job.usd = usd;
      job.missingCost = missing;
      job.submitted = submitted;
      job.state = 'failed';
      job.error = STORAGE_ERROR;
      publish(true);
      return;
    }
    this.nextCheck.delete(job.id);
    this.refresh();
  }

  stop(id: string): void {
    const job = this.jobs.find((j: FineJob) => j.id === id);
    if (job && !closed(job)) this.change(job, 'stopping');
  }

  private clean(job: FineJob): void {
    this.nextCheck.delete(job.id);
    this.verifyReadKey.delete(job.id);
    job.percent = 100;
  }

  private progress(job: FineJob, percent: number, phase: string): void {
    const value = Math.max(0, Math.min(99, Math.floor(percent)));
    if (job.state !== 'active' || (value === job.percent && phase === job.phase)) return;
    job.percent = value;
    job.phase = phase;
    publish();
  }

  remove(id: string): void {
    const job = this.jobs.find((j: FineJob) => j.id === id);
    if (!job || (job.provider === 'grok-batch' && (job.state === 'active' || (!closed(job) && !job.error)))) return;
    try {
      removeFineLayers(this.filesDir, job.id);
      removeFineReplies(this.root, job.id);
      fileIo.unlinkSync(this.root + '/' + job.id + '.json');
    } catch (_) {
      job.error = STORAGE_ERROR;
      publish();
      return;
    }
    this.clean(job);
    this.jobs = this.jobs.filter((j: FineJob) => j !== job);
    publish(true);
  }

  refresh(): void {
    this.startLettering();
    if (this.timer >= 0) clearTimeout(this.timer);
    this.timer = -1;
    if (this.running) this.wake = true;
    else if (this.hosts.length) void this.work();
  }

  private runnable(job: FineJob): boolean {
    if (job.provider !== 'grok-batch' || fineLettering(job)) return false;
    return job.state === 'active' || (job.state === 'stopping' && !job.error) ||
      (job.state === 'paused' && !job.error && job.pending.length > 0);
  }

  private async work(preparing: boolean = false): Promise<void> {
    this.running = true;
    this.wake = false;
    let soon = false;
    try {
      for (const job of this.jobs.slice().sort((a: FineJob, b: FineJob) =>
        Number(fineCreating(b)) - Number(fineCreating(a)))) {
        const host = this.hosts[this.hosts.length - 1];
        if (!host || !this.runnable(job)) continue;
        // Don't hold the blocking creation overlay open while polling old sessions.
        if (soon && !fineCreating(job) && job.state !== 'stopping') continue;
        if (preparing && (this.nextCheck.get(job.id) ?? 0) > Date.now()) continue;
        try {
          if (await this.advance(job, host)) {
            this.nextCheck.delete(job.id);
            soon = true;
          } else if (!closed(job)) this.nextCheck.set(job.id, Date.now() + 12000);
        } catch (error) {
          if (closed(job) || !this.jobs.includes(job)) continue;
          if (job.state === 'stopping' && !this.wake) job.error = (error as Error).message || '终止失败，请重试';
          else if (job.state !== 'stopping') {
            if (job.state !== 'paused') job.state = 'failed';
            job.error = (error as Error).message || '精翻失败，请检查网络或稍后重试';
          }
          try { this.save(job, true); } catch (_) { job.error = STORAGE_ERROR; publish(true); }
        }
      }
    } finally {
      this.running = false;
      this.startLettering();
      if (this.hosts.length && this.jobs.some((job: FineJob) => this.runnable(job))) {
        const preparingNext = soon && !this.wake;
        this.timer = setTimeout(() => {
          this.timer = -1;
          if (this.hosts.length) void this.work(preparingNext);
        }, this.wake || soon ? 40 : 12000);
      }
    }
  }

  private finish(job: FineJob, cancelled: boolean): void {
    if (!cancelled && (!fineLettering(job) || job.lettered !== job.record.pages)) {
      throw new Error('精翻嵌字尚未完成');
    }
    if (cancelled) removeFineLayers(this.filesDir, job.id);
    const previous = this.latest(job.record.site, job.record.gid, job.record.token);
    job.enabled = previous?.enabled ?? true;
    job.phase = cancelled ? '已终止' : '已完成';
    job.state = cancelled ? 'cancelled' : 'done';
    job.error = '';
    this.clean(job);
    if (cancelled) {
      job.lettered = 0;
      job.sheets = [];
      job.pending = [];
    }
    try { this.save(job, true); } catch (error) {
      job.state = cancelled ? 'stopping' : 'failed';
      throw error as Error;
    }
  }

  private received(job: FineJob, key: string): void {
    job.phase = '已收齐译文，等待本地嵌字';
    job.percent = 0;
    this.save(job);
    this.startLettering();
    if (job.route !== 'files' || job.readFingerprint) return;
    // Release published images as soon as the last cloud result is durable.
    // Neither a failed deletion nor a missing key may block local recovery.
    void this.releaseImages(job, key).then(() => {
      if (this.jobs.includes(job)) this.save(job);
    }).catch(() => {});
  }

  // Independent of polling: a long local render must not hold up uploads,
  // other books' receipts or the blocking creation dialog. Render one page
  // at a time, and never admit a second writer for the same temporary file.
  private startLettering(): void {
    const host = this.hosts[this.hosts.length - 1] ?? this.hidden[this.hidden.length - 1];
    if (!host) return;
    // Cancelling a queued book should not wait for an unrelated book.
    // The active writer will return here after dropping its in-flight page.
    for (const row of this.jobs) {
      if (row !== this.writer && row.state === 'stopping' && !row.error && fineLettering(row)) {
        try { this.finish(row, true); } catch (_) {
          row.error = '无法清理本地嵌字图层，请重试终止';
          try { this.save(row, true); } catch (_) { row.error = STORAGE_ERROR; publish(true); }
        }
      }
    }
    if (this.writer) return;
    const job = this.jobs.find((row: FineJob) => row.state === 'active' && !row.error && fineLettering(row));
    if (!job) return;
    this.writer = job;
    void this.letter(job, host);
  }

  private async letter(job: FineJob, host: FineHost): Promise<void> {
    const version = this.writerVersion;
    const active = (): boolean => version === this.writerVersion && this.jobs.includes(job) && job.state === 'active' &&
      (this.hosts.includes(host) || this.hidden.includes(host));
    try {
      const total = job.record.pages;
      const interval = Math.ceil(total / 32);
      const report = (count: number): void => {
        job.lettered = count;
        this.progress(job, 100 * count / total, '本地嵌字 ' + count + '/' + total + ' 页');
        // The atomic files record every page. Bound rewrites of the much
        // larger full-book receipt, especially for thousand-page galleries.
        if (count && count < total && count % interval === 0) this.save(job);
      };
      report(job.lettered ?? 0);
      await letterFinePages(this.filesDir, job, host, active, report);
      if (active()) this.finish(job, false);
    } catch (error) {
      if (!this.jobs.includes(job) || (job.state !== 'failed' && !active())) return;
      job.state = 'failed';
      job.error = (error as Error).message || '本地嵌字失败，请检查下载文件和存储空间';
      try { this.save(job, true); } catch (_) { job.error = STORAGE_ERROR; publish(true); }
    } finally {
      this.writer = undefined;
      this.startLettering();
    }
  }

  private async checkedKey(job: FineJob): Promise<string> {
    const key = await readFineKey();
    if (!key) throw new Error('未找到 Grok API Key，请先在「我的 → 翻译服务」中添加');
    if (await fineKeyId(key) !== job.fingerprint) throw new Error('请在翻译服务中恢复提交任务时的 API Key');
    return key;
  }

  private async verifyReader(job: FineJob, approved: boolean): Promise<string> {
    const key = await readFineKey();
    if (!key) throw new Error('未找到 Grok API Key，请先在「我的 → 翻译服务」中添加');
    const fingerprint = await fineKeyId(key);
    if (fingerprint === job.fingerprint || fingerprint === job.readFingerprint) return key;
    const batch = job.batchId;
    if (!approved || !batch) throw new Error('当前 API Key 与原任务不符，可核对同一团队的密钥');
    // Both IDs are random. Require the server to demonstrate access to this
    // particular batch and request before associating another key with it.
    if (!await batchContains(key, batch, job.pending[0].requestId)) {
      throw new Error('当前 API Key 未查到原请求，请确认密钥所属团队和批次权限');
    }
    if (job.state !== 'active' || job.batchId !== batch || !this.readOnlyBatch(job) || !this.jobs.includes(job)) {
      throw new Error('批次状态已变化，未更新查收权限');
    }
    job.readFingerprint = fingerprint;
    this.save(job);
    return key;
  }

  private acknowledge(job: FineJob, group: FineBatch, batchId: string): void {
    group.session = batchId;
    job.cloud = undefined;
    job.lookupRetries = 0;
    if (group.uploadError) group.uploadError = undefined;
    if (group.unlisted) group.unlisted = false;
    job.added = (job.added ?? 0) + 1;
    if (job.submitted + job.reused === job.record.pages) {
      job.phase = job.fileBatch ? 'Grok 正在导入文件，可关闭应用' : '已全部提交，可关闭应用';
      job.percent = 100;
    }
    this.save(job);
  }

  private async advance(job: FineJob, host: FineHost): Promise<boolean> {
    const approved = this.verifyReadKey.delete(job.id);
    if (job.state === 'active' && (approved || job.readFingerprint) && this.readOnlyBatch(job)) {
      const readerKey = await this.verifyReader(job, approved);
      if (job.state !== 'active' || !this.jobs.includes(job)) return false;
      // Never pass a replacement key to upload, cancellation or file cleanup.
      return this.queryAccepted(job, readerKey);
    }
    if (job.state === 'stopping' && !job.batchId && !job.fileBatch) {
      if (job.sheets.some((row) => !!row.asset)) await this.releaseImages(job, await this.checkedKey(job));
      this.finish(job, true);
      return false;
    }
    const unknown = job.pending.find((group: FineBatch) => !group.session);
    const retry = unknown ? this.retryMissing.delete(unknown.requestId) : false;
    const key = await this.checkedKey(job);
    if (job.fileBatch && !job.batchId) return this.submitFile(job, host, key);
    if (job.state === 'stopping') return this.cancel(job, key);
    if (unknown) {
      this.progress(job, job.percent, '正在核对 Grok 接收记录');
      const id = job.batchId;
      if (!id) throw new Error('缺少 Grok 批次编号，无法核对');
      if (!(await batchContains(key, id, unknown.requestId))) {
        if (retry && job.state === 'active') {
          const status = await batchStatus(key, id);
          if (status.total !== (job.added ?? 0)) throw new Error('Grok 批次总数与本机不符，请稍后重新核对');
          if (this.canReplaceEmpty(job)) {
            // A delayed inline add must not race the creation of a second paid batch.
            // Seal only an empty batch, then verify both the seal and the count.
            if (job.state !== 'active' || !this.hosts.includes(host)) return false;
            if (!status.stopped) await batchCancel(key, id);
            const sealed = await batchStatus(key, id);
            if (!sealed.stopped || sealed.total !== 0 || sealed.pending !== 0) {
              throw new Error('尚未确认旧批次为空且已取消，未创建新批次，请重新核对');
            }
            await this.upload(job, host, unknown.indices, unknown, true);
          } else {
            await this.upload(job, host, unknown.indices, unknown);
          }
          return true;
        }
        unknown.unlisted = true;
        throw new Error('暂未查到上次提交的分组，请稍后重试核对。为避免重复扣费，不会自动重投' +
          (unknown.uploadError ? '\n上次上传详情 · ' + unknown.uploadError : ''));
      }
      this.acknowledge(job, unknown, id);
    }
    if (job.state === 'active') {
      if (!job.sheets.length) {
        const base = this.jobs.find((j: FineJob) => j.id === job.base);
        if (job.base && !base) throw new Error('上次精翻已移除，请终止任务并重新选择画廊');
        await fineSources(job, host, base, (i: number): void => {
          if (i % 10 === 0) this.progress(job, 5 * i / job.record.pages,
            '核对下载文件 ' + (i + 1) + '/' + job.record.pages);
        });
        if (job.state !== 'active') return false;
        if (job.completed === job.record.pages) {
          this.received(job, key);
          return false;
        }
        this.save(job);
        return true;
      }
      const remaining = fineNext(job);
      if (remaining.length) {
        if (job.onlyReuse) throw new Error('可复用的页面已变化，未上传图片。请终止任务并重新确认精翻');
        if (!job.route) {
          await this.chooseRoute(job, host, remaining);
          return true;
        }
        if (job.route === 'files') {
          if (!job.allowFiles) throw new Error('待翻译图片超出直传容量，请确认使用 Grok Files 临时公开链接');
          const held = job.pending.reduce((n: number, g: FineBatch) => n + g.indices.length, 0);
          if (held && (job.waitingWave || held + this.groups(job, host, remaining)[0].length > FINE_LINK_LIMIT)) {
            if (!job.waitingWave) {
              job.waitingWave = true;
              job.phase = '等待当前批次完成，查收后继续上传其余页面';
              this.save(job);
            }
            return this.queryAccepted(job, key);
          }
          if (job.waitingWave && !job.pending.length) {
            await this.releaseImages(job, key);
            this.resetBatch(job);
            this.save(job);
            return true;
          }
        }
        await this.upload(job, host, remaining);
        return true;
      }
    }
    if (job.pending.length) return this.queryAccepted(job, key);
    if (job.completed === job.record.pages) this.received(job, key);
    return false;
  }

  private async queryAccepted(job: FineJob, key: string): Promise<boolean> {
    try {
      const again = await this.collect(job, key);
      if (job.lookupRetries) {
        job.lookupRetries = 0;
        publish();
      }
      return again;
    } catch (error) {
      // Retry only a fully acknowledged batch with no new work to send.
      if ((error as Error).name === 'FineLookupTransient' && job.state === 'active' && !job.error &&
        job.submitted + job.reused === job.record.pages && job.pending.every((b: FineBatch) => !!b.session) &&
        (job.lookupRetries ?? 0) < 3) {
        job.lookupRetries = (job.lookupRetries ?? 0) + 1;
        publish();
        return false;
      }
      throw error as Error;
    }
  }

  private groups(job: FineJob, host: FineHost, remaining: number[]): number[][] {
    return fineImageGroups(remaining, remaining.map((index: number) => host.path(job.record, index)),
      remaining.map((index: number) => job.sheets[index].bytes),
      remaining.map((index: number) => job.sheets[index].weight ?? 0), job.groupLimit, job.context);
  }

  private async chooseRoute(job: FineJob, host: FineHost, remaining: number[]): Promise<void> {
    for (let i = 0; i < remaining.length; i++) {
      if (job.state !== 'active' || !this.hosts.includes(host)) return;
      if (i % 5 === 0) this.progress(job, 5 + 5 * i / remaining.length,
        '检查图片尺寸 ' + (i + 1) + '/' + remaining.length + ' 页');
      const index = remaining[i];
      const sheet = job.sheets[index];
      if (!sheet.weight) sheet.weight = await finePageWeight(host.path(job.record, index), index);
    }
    await finePaths(job, host, remaining);
    if (job.state !== 'active' || !this.hosts.includes(host)) return;
    const groups = this.groups(job, host, remaining);
    const sizes = remaining.map((index: number) => job.sheets[index].bytes);
    const weights = remaining.map((index: number) => job.sheets[index].weight ?? 0);
    job.route = fineNeedsFiles(sizes, weights, job.context) ? 'files' : 'inline';
    this.progress(job, 10, groups.length === 1 ? '可一次提交，准备图片' : '按上下文容量分为 ' + groups.length + ' 组');
    this.save(job);
  }

  private async releaseImages(job: FineJob, key: string, completedOnly: boolean = false): Promise<void> {
    if (!job.allowFiles || job.route !== 'files') return;
    const indices: number[] = [];
    for (let i = 0; i < job.sheets.length; i++) {
      if (job.sheets[i].asset && (!completedOnly || job.sheets[i].done)) indices.push(i);
    }
    if (indices.length) await releaseFineImages(job, key, indices);
  }

  // File upload does not start inference. The separate creation call does.
  // Journal the name, file ID and request ID together before the billable POST.
  private async stageFile(job: FineJob, key: string, indices: number[], body: string, missing?: FineBatch): Promise<void> {
    const group: FineBatch = missing ?? { indices, requestId: util.generateRandomUUID(), session: '' };
    this.progress(job, 46, '正在上传整本到 Grok');
    const fileId = await uploadBatchFile(key, group.requestId, body, (sent: number, total: number) => {
      if (total <= 0 || sent < 0) return;
      const percentage = Math.min(100, Math.floor(100 * sent / total));
      this.progress(job, 46 + percentage * 0.48, '上传整本到 Grok · ' + percentage + '%');
    });
    this.resetBatch(job);
    group.unlisted = false;
    group.uploadError = undefined;
    if (!missing) {
      job.submitted += indices.length;
      job.pending.push(group);
    }
    job.fileBatch = { requestId: group.requestId, name: 'EhViewer-' + util.generateRandomUUID(),
      fileId, uploadedAt: Date.now(), creating: false };
    this.progress(job, 95, '整本上传完成，准备创建文件批次');
    this.save(job);
  }

  private async releaseFile(job: FineJob, key: string): Promise<void> {
    const file = job.fileBatch;
    if (!file) return;
    // The upload also has a server-side expiration in case the app never reopens.
    try { await deleteBatchFile(key, file.fileId); } catch (_) {}
    job.fileBatch = undefined;
  }

  private async submitFile(job: FineJob, host: FineHost, key: string): Promise<boolean> {
    const file = job.fileBatch;
    const group = job.pending[0];
    if (!file || job.pending.length !== 1 || group.session || group.requestId !== file.requestId) {
      throw new Error('整本文件与本机任务记录不匹配，已停止提交');
    }
    if (file.creating) {
      // A lost create receipt cannot be repaired with another create. Recover
      // the existing batch even if the user is trying to stop the job.
      this.progress(job, 97, '正在核对 Grok 文件批次');
      const id = await findFileBatch(key, file.name, file.fileId);
      if (!id) throw new Error('暂未查到文件批次，重试仅核对原批次，不会再次付费提交');
      job.batchId = id;
    } else {
      if (job.state === 'stopping') {
        await this.releaseFile(job, key);
        this.finish(job, true);
        return false;
      }
      if (job.state !== 'active' || !this.hosts.includes(host)) return false;
      if (Date.now() - file.uploadedAt >= 86400000) {
        await this.releaseFile(job, key);
        job.pending = [];
        job.submitted -= group.indices.length;
        throw new Error('未创建批次的临时文件已过期，重试将重新上传');
      }
      this.progress(job, 97, '正在创建 Grok 文件批次');
      file.creating = true;
      try {
        this.save(job);
        job.batchId = await createFileBatch(key, file.name, file.fileId);
      } catch (error) {
        if ((error as Error).name !== 'FineSubmissionUncertain') file.creating = false;
        throw error as Error;
      }
    }
    this.acknowledge(job, group, job.batchId);
    return true;
  }

  private async upload(job: FineJob, host: FineHost, remaining: number[], missing?: FineBatch,
    replaceEmpty: boolean = false): Promise<void> {
    const active = (): boolean => job.state === 'active' && this.hosts.includes(host) && this.jobs.includes(job);
    if (!active()) return;
    const groups = this.groups(job, host, remaining);
    const indices = groups[0];
    const paths = await finePaths(job, host, indices);
    if (!active()) return;
    const context = fineImageContext(job, indices);
    if (missing && groups.length !== 1) throw new Error('待补传图片分组已变化，请终止任务并重新确认精翻');
    const count = job.submitted + job.reused - (missing ? indices.length : 0);
    const start = 10;
    const fraction = (done: number): number => start + (98 - start) * (count + done) / job.record.pages;
    this.progress(job, fraction(0), '准备图片 · 剩余 ' + groups.length + ' 组');
    let images: string[];
    try {
      if (job.route === 'files') {
        const fileKey = await this.checkedKey(job);
        images = await fineHostedImages(job, host, fileKey, indices, active, () => this.save(job),
          (done: number, partial: number): void => {
            const step = count + done;
            this.progress(job, fraction(done + partial), '上传 Grok Files · ' + step + '/' + job.record.pages + ' 页');
          });
      } else {
        images = await fineImageInputs(paths, indices, active, (done: number, total: number): void => {
          this.progress(job, fraction(done * 0.4), '正在读取图片 ' + done + '/' + total + ' 页');
        });
      }
    } catch (error) {
      if (!active()) return;
      throw error as Error;
    }
    if (!active()) return;
    let references: FineReference[] = [];
    if (indices.length < job.record.pages) {
      const imageChars = images.reduce((sum: number, url: string) => sum + url.length, 0);
      references = await fineReferences(job, host, indices, imageChars, active);
    }
    if (!active()) return;
    await finePaths(job, host, indices);
    const key = await this.checkedKey(job);
    if (!active()) return;
    const responses = fineRequest(context, job.model, images, references);
    references.length = 0;
    images.length = 0;
    if (replaceEmpty || (!job.batchId && !missing && !job.pending.length && groups.length === 1 && useFileBatch(job, indices))) {
      await this.stageFile(job, key, indices, responses, missing);
      return;
    }
    if (!job.batchId) {
      job.batchId = await batchCreate(key, 'EhViewer-' + util.generateRandomUUID());
      job.added = 0;
      this.save(job);
      await this.checkedKey(job);
    }
    if (!active()) return;
    const id = job.batchId;
    const group: FineBatch = missing ?? { indices, requestId: util.generateRandomUUID(), session: '' };
    const prepared = job.route === 'files' ? indices.length : indices.length * 0.5;
    this.progress(job, fraction(prepared), '提交 Grok Batch · 剩余 ' + groups.length + ' 组');
    if (missing) {
      group.unlisted = false;
    } else {
      job.submitted += indices.length;
      job.pending.push(group);
    }
    try {
      // Persist both IDs before sending any billable bytes. Even a crash after a
      // successful POST can be recovered by listing the batch's request IDs.
      this.save(job);
      await batchAdd(key, id, group.requestId, responses);
    } catch (error) {
      if ((error as Error).name === 'FineSubmissionUncertain') group.uploadError = (error as Error).message;
      if (!missing && (error as Error).name !== 'FineSubmissionUncertain') {
        job.pending.pop();
        job.submitted -= indices.length;
        if ((error as Error).name === 'FineRequestTooLarge' && indices.length > 1) {
          if (job.route !== 'files') {
            job.route = 'files';
            throw new Error('Grok 拒收超限请求。请确认改用 Grok Files 临时公开链接');
          }
          job.groupLimit = Math.ceil(indices.length / 2);
          this.progress(job, job.percent, '翻译请求超出容量，正在重新分组');
          this.save(job);
          return;
        }
      }
      throw error as Error;
    }
    this.acknowledge(job, group, id);
  }

  private async accept(job: FineJob, key: string, answers: BatchAnswer[]): Promise<void> {
    const remaining = new Set<string>(job.pending.map((group: FineBatch) => group.requestId));
    if (answers.some((answer: BatchAnswer) => !remaining.delete(answer.requestId))) {
      throw new Error('Grok 返回了重复或未知的分组编号，请重新读取');
    }
    for (const answer of answers) {
      if (!this.jobs.includes(job)) return;
      const group = job.pending.find((row: FineBatch) => row.requestId === answer.requestId);
      if (!group) continue;
      const result = await fineDecode(answer, key, async (kind: string, text: string): Promise<void> => {
        await storeFineReply(this.root, job, group.requestId, kind, text, () => this.jobs.includes(job));
        this.save(job);
      });
      // Results describe requests that were accepted and may be billed.
      // Learn a narrower limit for an explicit retry, never resubmit here.
      if (group.indices.length > 1 && (answer.tooLarge || result.tooLarge)) {
        const limit = Math.ceil(group.indices.length / 2);
        job.groupLimit = Math.min(job.groupLimit ?? limit, limit);
      }
      if (result.reread) {
        group.tokens = result.tokens;
        group.usd = result.usd;
        if (job.state !== 'stopping' && !job.error) job.error = result.error + '。已保留云端结果，可重新读取';
      } else {
        const failure = fineReceive(job, group, result);
        if (failure && job.state !== 'stopping' && !job.error) job.error = failure;
      }
      this.save(job);
    }
  }

  private async collect(job: FineJob, key: string): Promise<boolean> {
    const id = job.batchId;
    if (!id) throw new Error('缺少 Grok 批次编号，无法重新读取');
    const status = await batchStatus(key, id);
    if (job.state === 'stopping' || !this.jobs.includes(job)) return false;
    // The timestamp is live UI state. An unchanged poll should not rewrite
    // the full gallery receipt and all translation rectangles every 12 seconds.
    const previous = job.cloud;
    job.cloud = { checkedAt: Date.now(), total: status.total, pending: status.pending, cancelled: status.cancelled,
      success: status.success, errors: status.errors };
    const changed = !previous || previous.total !== status.total || previous.pending !== status.pending ||
      previous.success !== status.success || previous.errors !== status.errors || previous.cancelled !== status.cancelled;
    if (changed || job.expiresAt !== status.expiresAt) {
      job.expiresAt = status.expiresAt;
      this.save(job);
    } else publish();
    if (job.fileBatch) {
      // Grok imports JSONL asynchronously. An initial zero count is normal
      // and never grounds for calling AddBatchRequests on this sealed batch.
      if (status.total === 0) {
        if (status.stopped || status.failedFile) {
          await this.releaseFile(job, key);
          job.submitted -= job.pending[0].indices.length;
          job.pending = [];
          this.resetBatch(job);
          job.route = 'files';
          throw new Error('Grok 未导入整本文件，批次已取消。请确认改用 Grok Files 临时公开链接');
        }
        if (status.expiresAt && status.expiresAt <= Date.now()) throw new Error('Grok 文件批次已到期，请检查云端记录');
        this.progress(job, 99, 'Grok 正在导入文件，可关闭应用');
        return false;
      }
      if (status.total !== 1) throw new Error('Grok 文件批次请求数异常，请核对原批次');
      await this.releaseFile(job, key);
      job.phase = '已全部提交，可关闭应用';
      job.percent = 100;
      this.save(job);
    }
    const added = job.added ?? job.pending.length;
    if (status.total - status.pending > added - job.pending.length) {
      const answers = await batchResults(key, id, job.pending.map((group: FineBatch) => group.requestId));
      if (!this.jobs.includes(job) || job.state === 'stopping') return false;
      await this.accept(job, key, answers);
    }
    if (job.state === 'stopping') return false;
    if (job.error) {
      if (!status.pending && status.total === added && !job.readFingerprint) await this.releaseImages(job, key);
      throw new Error(job.error);
    }
    if (job.completed === job.record.pages) {
      this.received(job, key);
      return false;
    }
    if (job.state === 'paused' && !job.readFingerprint && job.route === 'files' &&
      job.sheets.some((sheet) => sheet.done && !!sheet.asset)) {
      // A pause stops new uploads but already submitted groups can finish.
      // Release just those images, retaining the interrupted upload's IDs.
      await this.releaseImages(job, key, true);
      this.save(job);
    }
    if (job.waitingWave && !job.pending.length) return true;
    if (job.pending.length) {
      if (status.expiresAt && status.expiresAt <= Date.now()) throw new Error('Grok 批次已到期，部分结果尚未收取');
      if (!status.pending && (status.cancelled || status.stopped)) throw new Error('云端批次已取消，部分结果无法收取');
      if (!status.pending || status.total < added) {
        const error = new Error(status.total < added ? 'Grok 请求总数尚未同步，请稍后重新读取' :
          'Grok 结果尚未完整发布，请稍后重新读取');
        error.name = 'FineLookupTransient';
        throw error;
      }
    }
    return false;
  }

  private async cancel(job: FineJob, key: string): Promise<boolean> {
    const id = job.batchId;
    if (!id) return false;
    if (!job.cancelRequested) {
      await batchCancel(key, id);
      job.cancelRequested = true;
      this.save(job);
    }
    const status = await batchStatus(key, id);
    if (status.pending) return false;
    if (job.fileBatch) await this.releaseFile(job, key);
    if (status.total > status.cancelled && job.pending.length) {
      // The cancellation is already confirmed. Keep available receipts, but
      // missing or invalid output must not prevent termination.
      try {
        const answers = await batchResults(key, id, job.pending.map((group: FineBatch) => group.requestId));
        await this.accept(job, key, answers);
      } catch (_) { job.missingCost = true; }
    }
    if (job.pending.length) job.missingCost = true;
    await this.releaseImages(job, key);
    this.finish(job, true);
    return false;
  }
}

export const fineJobs: FineJobs = new FineJobs();
