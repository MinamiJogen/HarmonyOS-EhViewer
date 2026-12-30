import { common } from '@kit.AbilityKit';
import { BusinessError, request } from '@kit.BasicServicesKit';
import { fileIo, statfs } from '@kit.CoreFileKit';
import { beginModelChange, endModelChange, hasMangaModel, mangaModelPath, MANGA_MODEL_NAME, MODEL_BYTES, publishMangaModel, unlinkIfPresent } from './MangaModel';

// Pin the repository revision, never an expiring CDN redirect. No gallery
// cookies, gallery URLs or application proxy credentials enter this task.
const MODEL_URL: string = 'https://modelscope.cn/models/Tencent-Hunyuan/HY-MT1.5-1.8B-GGUF/' +
  'resolve/acac2122e32c8d7e6221fb135f918f6e6c87ce49/' + MANGA_MODEL_NAME;
const TITLE: string = '混元离线翻译模型 HY-MT1.5';
const TASK_NOT_FOUND: number = 21900006;
export const MANGA_DOWNLOAD_KEY: string = 'manga_model_download';

export class MangaDownloadState {
  message: string;
  percent: number;
  active: boolean;
  cancellable: boolean;
  paused: boolean;

  constructor(message: string = '', percent: number = 0, active: boolean = false,
    cancellable: boolean = false, paused: boolean = false) {
    this.message = message;
    this.percent = percent;
    this.active = active;
    this.cancellable = cancellable;
    this.paused = paused;
  }
}

// One background transfer per process, independent of the reader's page
// lifetime. Persist the task ID before starting so a restarted app can
// reattach or verify an already completed file instead of downloading again.
class MangaDownload {
  private dir: string = '';
  private temp: string = '';
  private tid: string = '';
  private task?: request.agent.Task;
  private finishing: boolean = false;
  private percent: number = 0;

  private pending(path: string): boolean | undefined {
    try {
      return fileIo.accessSync(path + '.download.id');
    } catch (_) {
      this.update('无法读取下载记录，请检查存储空间后重试');
      return undefined;
    }
  }

  private update(message: string, cancellable: boolean = false, paused: boolean = false): void {
    AppStorage.setOrCreate<MangaDownloadState>(MANGA_DOWNLOAD_KEY,
      new MangaDownloadState(message, this.percent, !!this.dir, cancellable, paused));
  }

  private acquire(dir: string): boolean {
    if (this.dir || !mangaModelPath(dir)) return false;
    try {
      beginModelChange();
    } catch (_) {
      return false;
    }
    this.dir = dir;
    this.temp = mangaModelPath(dir) + '.download';
    this.percent = 0;
    this.update('正在准备下载…');
    return true;
  }

  private release(message: string): void {
    this.dir = '';
    this.task = undefined;
    this.tid = '';
    this.finishing = false;
    endModelChange();
    this.update(message);
  }

  async start(context: common.UIAbilityContext, wifiOnly: boolean = true): Promise<void> {
    const path = mangaModelPath(context.filesDir);
    if (!path || this.dir || hasMangaModel(context.filesDir)) return;
    if (!canIUse('SystemCapability.Request.FileTransferAgent')) {
      this.update('此设备不支持系统下载，请从本地文件导入');
      return;
    }
    const pending = this.pending(path);
    if (pending === undefined) return;
    if (pending) {
      await this.restore(context);
      return;
    }
    if (!this.acquire(context.filesDir)) return;
    try {
      await unlinkIfPresent(this.temp);
      if (await statfs.getFreeSize(this.dir) < MODEL_BYTES) {
        this.release('空间不足，请至少腾出 1.13 GB 后重试');
        return;
      }
      const task = await request.agent.create(context, {
        action: request.agent.Action.DOWNLOAD,
        mode: request.agent.Mode.BACKGROUND,
        title: TITLE,
        url: MODEL_URL,
        saveas: this.temp,
        network: wifiOnly ? request.agent.Network.WIFI : request.agent.Network.ANY,
        metered: !wifiOnly,
        roaming: false,
        redirect: true,
        overwrite: true,
        retry: true
      });
      this.tid = task.tid;
      const marker = await fileIo.open(this.temp + '.id',
        fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
      try {
        if (await fileIo.write(marker.fd, task.tid) !== task.tid.length) throw new Error('无法记录下载任务');
      } finally {
        await fileIo.close(marker);
      }
      this.listen(task);
      try {
        await task.start();
      } catch (_) {
        if (this.task === task) await this.finish(false, '无法开始下载，请检查网络后重试');
      }
    } catch (_) {
      await this.finish(false, '无法开始下载，请检查网络与存储空间后重试');
    }
  }

  async restore(context: common.UIAbilityContext): Promise<void> {
    const path = mangaModelPath(context.filesDir);
    if (!path || !canIUse('SystemCapability.Request.FileTransferAgent') || this.finishing) return;
    if (this.task) {
      await this.refresh(this.task);
      return;
    }
    if (this.dir || !this.pending(path) || !this.acquire(context.filesDir)) return;
    try {
      const id = await fileIo.readText(this.temp + '.id');
      if (!id || id.length > 128) {
        await this.finish(false, '下载记录不完整，请重新下载');
        return;
      }
      const info = await request.agent.show(id);
      // A restored marker must never attach to or remove an unrelated task.
      if (info.title !== TITLE || info.action !== request.agent.Action.DOWNLOAD ||
        (info.saveas && info.saveas !== this.temp)) {
        await this.finish(false, '下载记录已失效，请重试');
        return;
      }
      this.tid = id;
      if (await this.checkTerminal(info.progress.state)) return;
      const task = await request.agent.getTask(context, id);
      this.listen(task);
      await this.refresh(task, true);
    } catch (error) {
      if (this.finishing || !this.dir) return;
      if ((error as BusinessError).code === TASK_NOT_FOUND) {
        // The system may have expired its record after completing the file.
        await this.finish(true, '下载任务已失效，请重试');
      } else {
        // Keep the marker on a transient service error. A second writer must
        // never truncate a file the OS could still be downloading.
        this.release('暂时无法连接系统下载服务，请重试');
      }
    }
  }

  // Recheck after attaching listeners and on foreground return. The OS
  // may finish while the application process is frozen.
  private async refresh(task: request.agent.Task, attached: boolean = false): Promise<void> {
    try {
      const current = await request.agent.show(task.tid);
      if (this.task !== task || this.finishing || await this.checkTerminal(current.progress.state)) return;
      if (attached && current.progress.state === request.agent.State.INITIALIZED) {
        await task.start();
      } else {
        this.progress(task, current.progress);
      }
    } catch (error) {
      if (this.task !== task || this.finishing) return;
      if ((error as BusinessError).code === TASK_NOT_FOUND) {
        await this.finish(true, '下载任务已失效，请重试');
      } else {
        this.update('暂时无法获取下载进度', true);
      }
    }
  }

  private async checkTerminal(state: request.agent.State): Promise<boolean> {
    if (state === request.agent.State.COMPLETED) {
      await this.finish(true);
      return true;
    }
    if (state === request.agent.State.FAILED || state === request.agent.State.REMOVED ||
      state === request.agent.State.STOPPED) {
      await this.finish(false, '下载已中断，请重试或导入本地模型');
      return true;
    }
    return false;
  }

  private listen(task: request.agent.Task): void {
    this.task = task;
    this.update('正在连接魔搭…', true);
    task.on('progress', (value: request.agent.Progress) => this.progress(task, value));
    task.on('wait', () => {
      if (this.task === task && !this.finishing) this.waiting(task);
    });
    task.on('pause', (value: request.agent.Progress) => this.progress(task, value));
    task.on('resume', (value: request.agent.Progress) => this.progress(task, value));
    task.on('completed', () => {
      if (this.task === task) void this.finish(true);
    });
    task.on('failed', () => {
      if (this.task === task) void this.finish(false, '下载失败，请检查网络与空间，或导入本地模型');
    });
    task.on('remove', () => {
      if (this.task === task) void this.finish(false);
    });
  }

  private waiting(task: request.agent.Task): void {
    this.update(task.config.network === request.agent.Network.WIFI ? '等待可用的 Wi-Fi' : '等待可用网络', true);
  }

  private progress(task: request.agent.Task, value: request.agent.Progress): void {
    if (this.task !== task || this.finishing) return;
    if (value.processed > MODEL_BYTES) {
      void this.finish(false, '文件大小异常，请重试或导入本地模型');
      return;
    }
    this.percent = Math.min(99, Math.floor(100 * value.processed / MODEL_BYTES));
    if (value.state === request.agent.State.WAITING) {
      this.waiting(task);
    } else if (value.state === request.agent.State.PAUSED) {
      this.update('下载已暂停 · ' + this.percent + '%', true, true);
    } else {
      this.update('正在下载混元 · ' + this.percent + '%', true);
    }
  }

  async pause(): Promise<void> {
    const task = this.task;
    if (!task || this.finishing) return;
    try {
      await task.pause();
    } catch (_) {
      if (this.task === task && !this.finishing) this.update('暂停失败，请重试', true);
    }
  }

  async resume(): Promise<void> {
    const task = this.task;
    if (!task || this.finishing) return;
    try {
      await task.resume();
    } catch (_) {
      if (this.task === task && !this.finishing) this.update('恢复失败，请重试', true, true);
    }
  }

  async cancel(): Promise<void> {
    if (this.task) await this.finish(false);
  }

  private async finish(verify: boolean, message: string = ''): Promise<void> {
    if (!this.dir || this.finishing) return;
    this.finishing = true;
    if (verify) this.percent = 100;
    this.update(verify ? '正在校验模型…' : '正在清理下载…');
    if (verify) {
      try {
        if (await publishMangaModel(this.temp, this.dir)) {
          message = '';
        } else {
          message = '模型大小或校验值不符，请重新下载';
        }
      } catch (_) {
        if (!message) message = '模型校验失败，请检查存储空间后重试';
      }
    }
    try {
      if (this.tid) {
        try {
          await request.agent.remove(this.tid);
        } catch (error) {
          if ((error as BusinessError).code !== TASK_NOT_FOUND) throw new Error('未能清理下载任务');
        }
      }
      await unlinkIfPresent(this.temp);
      await unlinkIfPresent(this.temp + '.id');
    } catch (_) {
      message = '未能清理下载任务，请重新进入阅读器重试';
    }
    this.release(message);
  }
}

export const mangaDownload: MangaDownload = new MangaDownload();
