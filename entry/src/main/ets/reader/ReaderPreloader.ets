import { NativeGalleryImagePage } from '../ehviewer/EhNative';

export interface ReaderResolvedPage {
  page: NativeGalleryImagePage;
  displayUrl: string;
}

type ReaderPageLoader = (index: number) => Promise<ReaderResolvedPage>;

class ReaderPageJob {
  readonly result: Promise<ReaderResolvedPage>;
  ready?: ReaderResolvedPage;
  running: boolean = false;
  resolve: (value: ReaderResolvedPage) => void = () => {};
  reject: (error: Error) => void = () => {};

  constructor() {
    this.result = new Promise<ReaderResolvedPage>((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
    });
    // A speculative page may never acquire a UI subscriber. Subscribers still
    // receive the original rejection and can explicitly retry a failed page.
    this.result.catch(() => {});
  }
}

// One job includes preview lookup, page metadata and the image file. Swiper
// children join that same job even when mounted before a preload completes.
export class ReaderPreloader {
  private readonly jobs: Map<number, ReaderPageJob> = new Map();
  private readonly load: ReaderPageLoader;
  private readonly backgroundLimit: number;
  private order: number[] = [];
  private current: number = -1;
  private direction: number = 1;
  private active: number = 0;

  constructor(load: ReaderPageLoader, backgroundLimit: number) {
    this.load = load;
    this.backgroundLimit = backgroundLimit;
  }

  public focus(index: number, total: number, radius: number): void {
    if (this.current >= 0 && this.current !== index) {
      this.direction = index > this.current ? 1 : -1;
    }
    this.current = index;
    this.order = [index];
    for (let distance = 1; distance <= radius; distance++) {
      for (const next of [index + distance * this.direction, index - distance * this.direction]) {
        if (next >= 0 && next < total) {
          this.order.push(next);
        }
      }
    }
    this.jobs.forEach((job: ReaderPageJob, pageIndex: number) => {
      // A quick reversal can still rejoin an in-flight transfer. Never start
      // queued work outside the new window or retain distant results.
      if (!job.running && !this.contains(pageIndex)) {
        this.jobs.delete(pageIndex);
        if (!job.ready) {
          job.reject(new Error('已离开预载范围'));
        }
      }
    });
    for (const pageIndex of this.order) {
      if (!this.jobs.has(pageIndex)) {
        this.jobs.set(pageIndex, new ReaderPageJob());
      }
    }
    this.pump();
  }

  public contains(index: number): boolean {
    return this.order.indexOf(index) >= 0;
  }

  public request(index: number): Promise<ReaderResolvedPage> {
    const pending = this.jobs.get(index);
    if (pending) {
      return pending.result;
    }
    if (!this.contains(index)) {
      return Promise.reject(new Error('已离开预载范围'));
    }
    const job = new ReaderPageJob();
    this.jobs.set(index, job);
    this.pump();
    return job.result;
  }

  public ready(index: number): ReaderResolvedPage | undefined {
    return this.jobs.get(index)?.ready;
  }

  // Translation can join an existing preload, but must never start a download.
  public existing(index: number): Promise<ReaderResolvedPage> | undefined {
    return this.jobs.get(index)?.result;
  }

  public invalidate(index: number, displayUrl: string): ReaderResolvedPage | undefined {
    const ready = this.ready(index);
    if (ready && ready.displayUrl === displayUrl) {
      this.jobs.delete(index);
      return ready;
    }
    return undefined;
  }

  public clear(): void {
    this.current = -1;
    this.direction = 1;
    this.order = [];
    this.jobs.forEach((job: ReaderPageJob) => {
      if (!job.ready) {
        job.reject(new Error('阅读页已失效'));
      }
    });
    this.jobs.clear();
    this.active = 0;
  }

  private pump(): void {
    for (const index of this.order) {
      const job = this.jobs.get(index);
      if (!job || job.running || job.ready) {
        continue;
      }
      // Reserve one slot for the visible page, even when both background
      // slots are occupied by an earlier window.
      const foreground = index === this.current || this.jobs.get(this.current)?.running;
      if (this.active >= this.backgroundLimit + (foreground ? 1 : 0)) {
        break;
      }
      this.active++;
      job.running = true;
      void this.run(index, job);
    }
  }

  private async run(index: number, job: ReaderPageJob): Promise<void> {
    try {
      const value = await this.load(index);
      if (this.jobs.get(index) === job) {
        job.ready = value;
        job.resolve(value);
      }
    } catch (error) {
      job.reject(error as Error);
    } finally {
      if (this.jobs.get(index) === job) {
        job.running = false;
        this.active--;
        if (!job.ready || !this.contains(index)) {
          this.jobs.delete(index);
        }
        this.pump();
      }
    }
  }
}
