import mangaMT from 'libmangamt.so';
import { recognizeMangaPage } from './MangaOcr';
import { MangaRegion } from './MangaRegions';
import { mangaImageKey, readMangaCache, writeMangaCache } from './MangaCache';

export class MangaPage {
  index: number;
  generation: number;
  uri: string;
  regions: MangaRegion[];
  key: string;
  partial: boolean;
  message: string = '';

  constructor(index: number = -1, generation: number = -1, uri: string = '', regions: MangaRegion[] = [],
    key: string = '', partial: boolean = false) {
    this.index = index;
    this.generation = generation;
    this.uri = uri;
    this.regions = regions;
    this.key = key;
    this.partial = partial;
  }

  static async cached(dir: string, index: number, generation: number, uri: string): Promise<MangaPage> {
    const key = await mangaImageKey(uri);
    const page = new MangaPage(index, generation, uri, [], key);
    if (key) {
      const entry = await readMangaCache(dir, key);
      page.regions = entry.regions;
      page.partial = entry.partial;
    }
    return page;
  }

  matches(index: number, generation: number, uri: string): boolean {
    return this.index === index && this.generation === generation && this.uri === uri && uri.length > 0;
  }
}

const MAX_BLOCKS: number = 32; // Native limit per call, not per page.
const MAX_REGIONS: number = 256;
const MAX_SEGMENT: number = 240;

// A new object notifies other open readers even when the same key is cleared twice.
export class MangaRemoval {
  key: string;

  constructor(key: string = '') {
    this.key = key;
  }
}

function usableTranslation(text: string, original: string): boolean {
  return /[\u3400-\u9fff]/.test(text) && text !== original && text.length <= Math.max(24, original.length * 3) &&
    !/[\u0000-\u0008\uFFFD]|<｜hy_|<\|(?:im_|plamo:)|(.{2,})\1{4}/.test(text);
}

// Long narration may span multiple calls. Never draw half a balloon.
function segments(text: string): string[] {
  if (text.length > 720) return [];
  const result: string[] = [];
  let rest = text;
  while (rest.length > MAX_SEGMENT) {
    let at = MAX_SEGMENT;
    while (at > MAX_SEGMENT / 2 && !/[。！？.!?、，,\s]/.test(rest[at - 1])) at--;
    if (at <= MAX_SEGMENT / 2) at = MAX_SEGMENT;
    if (/[\uD800-\uDBFF]/.test(rest[at - 1])) at--;
    const part = rest.slice(0, at).trim();
    if (part) result.push(part);
    rest = rest.slice(at).trim();
  }
  if (rest) result.push(rest);
  return result;
}

class MangaBalloon {
  source: MangaRegion;
  parts: string[];
  answers: string[] = [];
  cached: boolean;

  constructor(box: MangaRegion, cached: MangaRegion[]) {
    this.source = box;
    const index = cached.findIndex((item: MangaRegion) => sameBox(box, item));
    this.cached = index >= 0;
    this.parts = segments(box.text);
    if (this.cached) this.answers.push(cached.splice(index, 1)[0].text);
  }

  result(): MangaRegion | undefined {
    if (!this.answers.length || (!this.cached && this.answers.length !== this.parts.length) ||
      this.answers.some((s: string) => !s)) return undefined;
    const text = this.answers.join('');
    if (text.length > 720) return undefined;
    const box = this.source;
    return { x: box.x, y: box.y, width: box.width, height: box.height, text };
  }
}

// Core Vision can shift a box slightly on a retry. Match at most one old
// result per box and keep unrelated saved regions if OCR now misses them.
function sameBox(a: MangaRegion, b: MangaRegion): boolean {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  const area = w * h;
  return w > 0 && h > 0 && area >= 0.85 * (a.width * a.height + b.width * b.height - area);
}

class MangaBatch {
  previous: string[];
  lines: string[] = [];
  owners: MangaBalloon[] = [];

  constructor(previous: string[]) {
    this.previous = previous.slice(-2);
  }
}

type Progress = (message: string) => void;

class MangaJob {
  page: MangaPage;
  model: string;
  manual: boolean;
  valid: () => boolean;
  running: boolean = false;
  inferring: boolean = false;
  cancelled: boolean = false;
  visible: boolean = false;
  requested: boolean = false;
  resume: () => void = () => {};
  notify: Progress = () => {};
  status: string = '';
  done: Promise<string> = Promise.resolve('');

  constructor(page: MangaPage, model: string, manual: boolean, valid: () => boolean) {
    this.page = page;
    this.model = model;
    this.manual = manual;
    this.valid = valid;
  }

  live(): boolean {
    return !this.cancelled && this.valid();
  }

  progress(message: string): void {
    this.status = message;
    if (!this.cancelled) this.notify(message);
  }
}

// Core Vision and the native bridge admit one job each. Share the lease across
// reader windows. Cache lookups never wait behind OCR or inference.
let active: MangaJob | undefined;
const waiting: MangaJob[] = [];

function acquireEngine(job: MangaJob): Promise<void> {
  if (!active) {
    active = job;
    job.running = true;
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    job.resume = resolve;
    waiting.push(job);
  });
}

function releaseEngine(job: MangaJob): void {
  if (active !== job) return;
  active = undefined;
  if (!waiting.length) return;
  let index = waiting.findIndex((item: MangaJob) => item.visible);
  if (index < 0) index = waiting.findIndex((item: MangaJob) => item.manual);
  if (index < 0) index = waiting.findIndex((item: MangaJob) => item.requested);
  const next = waiting.splice(Math.max(0, index), 1)[0];
  active = next;
  next.running = true;
  next.resume();
}

export class MangaQueue {
  private jobs: MangaJob[] = [];
  private tails: Map<number, string[]> = new Map();
  onBusy: (busy: boolean) => void = () => {};
  onSaved: (page: MangaPage) => void = () => {};

  busy(): boolean {
    return this.jobs.some((job: MangaJob) => !!job.model);
  }

  stopping(): boolean {
    return this.jobs.some((job: MangaJob) => job.running && job.cancelled);
  }

  // Keep active and explicit work, plus up to one spread of accepted auto
  // requests. A long swipe must not leave the reader processing a whole book.
  reset(turn: boolean): void {
    if (!turn) this.tails.clear();
    let pending = 0;
    for (let i = this.jobs.length - 1; i >= 0; i--) {
      const job = this.jobs[i];
      job.notify = () => {};
      job.visible = false;
      if (job.cancelled || (turn && (job.running || job.manual))) continue;
      if (turn && job.model && job.requested && pending++ < 2) continue;
      job.cancelled = true;
      if (job.inferring) mangaMT.cancel();
      const index = waiting.indexOf(job);
      if (index >= 0) {
        waiting.splice(index, 1);
        job.resume();
      }
    }
  }

  async request(page: MangaPage, model: string, dir: string, manual: boolean, valid: () => boolean,
    notify?: Progress, after?: Promise<string>): Promise<MangaPage> {
    let job = this.jobs.find((item: MangaJob) => item.live() && (!model || item.model === model) &&
      item.page.matches(page.index, page.generation, page.uri));
    if (!job) {
      job = new MangaJob(page, model, manual, valid);
      this.jobs.push(job);
      if (model) this.onBusy(true);
      job.done = this.execute(job, dir, after);
    }
    if (manual) job.manual = true;
    if (notify) {
      job.visible = true;
      job.requested = true;
      job.notify = notify;
      notify(job.status);
    }
    const message = await job.done;
    if (!job.live()) return new MangaPage();
    job.page.message = message;
    return job.page;
  }

  private async execute(job: MangaJob, dir: string, after?: Promise<string>): Promise<string> {
    try {
      if (job.model) job.progress('正在读取翻译结果');
      job.page = await MangaPage.cached(dir, job.page.index, job.page.generation, job.page.uri);
      if (!job.live()) return '';
      if (job.page.regions.length && !job.page.partial) {
        // A cached translation can supply a short reference without persisting OCR input.
        if (!this.tails.has(job.page.index)) this.remember(job.page.index, job.page.regions);
        return '';
      }
      if (!job.model) return '';
      job.progress('正在等待翻译第 ' + (job.page.index + 1) + ' 页');
      if (after) await after;
      if (!job.live()) return '';
      await acquireEngine(job);
      if (!job.live()) return '';
      return await this.process(job, dir);
    } catch (_) {
      return job.running ? '本地翻译失败，请检查模型与可用内存' : '读取翻译结果失败';
    } finally {
      releaseEngine(job);
      const index = this.jobs.indexOf(job);
      if (index >= 0) this.jobs.splice(index, 1);
      if (job.model && !this.busy()) this.onBusy(false);
    }
  }

  private remember(index: number, rows: MangaRegion[]): void {
    this.tails.forEach((_: string[], page: number) => {
      if (Math.abs(index - page) > 3) this.tails.delete(page);
    });
    const tail: string[] = [];
    for (const row of rows.slice(-2)) tail.push(...segments(row.text));
    this.tails.set(index, tail.slice(-2));
  }

  private async process(job: MangaJob, dir: string): Promise<string> {
    const page = job.page;
    job.progress('正在识别本页文字');
    let source: MangaRegion[];
    try {
      source = await recognizeMangaPage(page.uri);
    } catch (error) {
      // MangaOcr replaces SDK errors (which may contain paths) with public messages.
      return (error as Error).message;
    }
    if (!job.live()) return '';
    if (!source.length) return '本页未识别到适合翻译的外文';
    const unmatched = page.regions.slice();
    const balloons = source.slice(0, MAX_REGIONS).map((box: MangaRegion) => new MangaBalloon(box, unmatched));
    const batches: MangaBatch[] = [];
    let previous = this.tails.get(page.index - 1) ?? [];
    let batch: MangaBatch | undefined;
    let total = 0;
    for (const balloon of balloons) {
      // An already translated bubble contributes context, but no new inference.
      if (balloon.cached) batch = undefined;
      for (const part of balloon.parts) {
        if (!balloon.cached) {
          if (!batch || batch.lines.length === MAX_BLOCKS) {
            batch = new MangaBatch(previous);
            batches.push(batch);
          }
          batch.lines.push(part);
          batch.owners.push(balloon);
          total++;
        }
        previous = previous.concat([part]).slice(-2);
      }
    }
    if (!total && page.partial) {
      this.remember(page.index, source);
      return '没有识别到新的可翻译文字，已保留已有译文';
    }
    let completed = 0;
    for (const group of batches) {
      if (!job.live()) return '';
      job.progress('正在加载模型 · ' + completed + '/' + total + ' 段');
      const timer = setInterval(() => {
        if (job.live()) job.progress('已翻译 ' + (completed + mangaMT.completed()) + '/' + total + ' 段');
      }, 500);
      job.inferring = true;
      try {
        const answers = await mangaMT.translate(job.model, group.lines, group.previous);
        if (!job.live()) return '';
        if (answers.length !== group.lines.length) {
          if (!completed) return '译文数量不匹配，已保留原图';
          break;
        }
        for (let i = 0; i < answers.length; i++) {
          const text = answers[i].trim();
          group.owners[i].answers.push(usableTranslation(text, group.lines[i]) ? text : '');
        }
        completed += answers.length;
      } catch (_) {
        if (!job.live()) return '';
        // A failed later batch must not throw away already completed balloons.
        if (!completed) return '本地翻译失败，请检查模型与可用内存';
        break;
      } finally {
        job.inferring = false;
        clearInterval(timer);
      }
    }
    if (!job.live()) return '';
    this.remember(page.index, source);
    const regions: MangaRegion[] = [];
    for (const balloon of balloons) {
      const row = balloon.result();
      if (row) regions.push(row);
    }
    const skipped = source.length - regions.length;
    if (!regions.length) return '未获得可用译文，已保留原图';
    // A weaker OCR pass cannot erase previous work or certify a page as complete.
    if (regions.length + unmatched.length > MAX_REGIONS) return '文字区域过多，已保留原有译文';
    page.regions = regions.concat(unmatched);
    page.partial = skipped > 0 || unmatched.length > 0;
    const saved = await writeMangaCache(dir, page.key, page.regions, () => job.live(), page.partial);
    if (!job.live()) return '';
    if (!saved) return '本页已翻译，但未能保存译文';
    this.onSaved(page);
    return skipped ? '已嵌字 ' + page.regions.length + ' 处，另 ' + skipped + ' 处保留原文' : '';
  }
}

// A session is one visible slot. Detaching it never owns or cancels a native job.
export class MangaSession {
  page: MangaPage = new MangaPage();
  visible: boolean = false;
  status: string = '';
  private serial: number = 0;

  reset(keepResult: boolean = false): void {
    ++this.serial;
    this.status = '';
    if (keepResult) return;
    this.visible = false;
    this.page = new MangaPage();
  }

  async translate(queue: MangaQueue, page: MangaPage, model: string, filesDir: string, manual: boolean,
    valid: () => boolean, visible: () => boolean, after?: Promise<string>): Promise<string> {
    const ticket = ++this.serial;
    const current = (): boolean => ticket === this.serial && visible();
    const result = await queue.request(page, model, filesDir, manual, valid, (message: string) => {
      if (current()) this.status = message;
    }, after);
    if (ticket === this.serial) this.status = '';
    if (!current()) return '';
    if (result.regions.length) {
      this.page = result;
      this.visible = true;
    }
    return result.message;
  }
}
