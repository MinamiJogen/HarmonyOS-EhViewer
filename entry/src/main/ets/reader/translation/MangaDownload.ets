import { common } from '@kit.AbilityKit';
import { BusinessError, request } from '@kit.BasicServicesKit';
import { fileIo, statfs } from '@kit.CoreFileKit';
import {
  beginModelChange, endModelChange, hasMangaModel, MANGA_MODELS, mangaModelInfo, MangaModelInfo,
  mangaModelPath, publishMangaModel, unlinkIfPresent
} from './MangaModel';

const TASK_NOT_FOUND: number = 21900006;
export const MANGA_DOWNLOAD_KEY: string = 'manga_model_download';

class TransferResponse {
  status: number = 0;
  fault?: request.agent.Faults;
}

function downloadFailure(status: number, fault?: request.agent.Faults): string {
  if (status >= 400 && status <= 599) {
    if (status === 403) return '下载失败，魔搭拒绝请求（HTTP 403）';
    if (status === 429) return '请求过于频繁，请稍后重试（HTTP 429）';
    return '模型下载失败（HTTP ' + status + '），请稍后重试';
  }
  switch (fault) {
    case request.agent.Faults.DISCONNECTED: return '网络已断开，请连接网络后重试';
    case request.agent.Faults.DNS: return '无法解析模型下载地址，请检查网络后重试';
    case request.agent.Faults.TCP: return '无法连接模型下载服务器，请检查网络后重试';
    case request.agent.Faults.SSL: return '无法建立安全连接，请检查设备时间和网络';
    case request.agent.Faults.REDIRECT: return '模型下载地址跳转失败，请稍后重试';
    case request.agent.Faults.TIMEOUT:
    case request.agent.Faults.LOW_SPEED: return '模型下载超时，请检查网络后重试';
    case request.agent.Faults.FSIO: return '模型文件写入失败，请检查存储空间';
    case request.agent.Faults.PROTOCOL: return '模型下载服务器响应异常，请稍后重试';
    default: return '模型下载失败，请重试或从本地导入';
  }
}

export class MangaDownloadState {
  message: string;
  percent: number;
  active: boolean;
  cancellable: boolean;
  paused: boolean;
  modelId: string;
  waitingWifiTaskId: string;

  constructor(message: string = '', percent: number = 0, active: boolean = false,
    cancellable: boolean = false, paused: boolean = false, modelId: string = '', waitingWifiTaskId: string = '') {
    this.message = message;
    this.percent = percent;
    this.active = active;
    this.cancellable = cancellable;
    this.paused = paused;
    this.modelId = modelId;
    this.waitingWifiTaskId = waitingWifiTaskId;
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
  private waitingWifiTaskId: string = '';
  private percent: number = 0;
  private model: MangaModelInfo = MANGA_MODELS[0];

  private title(): string {
    return this.model.id === 'hunyuan' ? '混元离线翻译模型 HY-MT1.5' : this.model.title + '离线翻译模型';
  }

  private pending(dir: string): string | undefined {
    try {
      for (const model of MANGA_MODELS) {
        const path = mangaModelPath(dir, model.id);
        if (path && fileIo.accessSync(path + '.download.id')) return model.id;
      }
      return '';
    } catch (_) {
      this.update('无法读取下载记录，请检查存储空间后重试');
      return undefined;
    }
  }

  private update(message: string, cancellable: boolean = false, paused: boolean = false,
    waitingWifiTaskId: string = ''): void {
    this.waitingWifiTaskId = waitingWifiTaskId;
    AppStorage.setOrCreate<MangaDownloadState>(MANGA_DOWNLOAD_KEY,
      new MangaDownloadState(message, this.percent, !!this.dir, cancellable, paused, this.model.id, waitingWifiTaskId));
  }

  private acquire(dir: string, id: string): boolean {
    const path = mangaModelPath(dir, id);
    if (this.dir || !path) return false;
    try {
      beginModelChange();
    } catch (_) {
      return false;
    }
    this.dir = dir;
    this.model = mangaModelInfo(id);
    this.temp = path + '.download';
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

  async start(context: common.UIAbilityContext, id: string, wifiOnly: boolean = true): Promise<void> {
    const path = mangaModelPath(context.filesDir, id);
    if (!path || this.dir || hasMangaModel(context.filesDir, id)) return;
    this.model = mangaModelInfo(id);
    this.percent = 0;
    if (!canIUse('SystemCapability.Request.FileTransferAgent')) {
      this.update('此设备不支持系统下载，请从本地文件导入');
      return;
    }
    const pending = this.pending(context.filesDir);
    if (pending === undefined) return;
    if (pending) {
      await this.restore(context);
      return;
    }
    if (!this.acquire(context.filesDir, id)) return;
    await this.createTask(context, wifiOnly);
  }

  private async createTask(context: common.UIAbilityContext, wifiOnly: boolean): Promise<void> {
    try {
      await unlinkIfPresent(this.temp);
      if (await statfs.getFreeSize(this.dir) < this.model.bytes) {
        this.release('空间不足，请至少腾出 ' + this.model.size + ' 后重试');
        return;
      }
      // No gallery cookies, gallery URLs or application proxy credentials.
      const task = await request.agent.create(context, {
        action: request.agent.Action.DOWNLOAD,
        mode: request.agent.Mode.BACKGROUND,
        title: this.title(),
        url: this.model.url,
        // ModelScope's redirected file host rejects requests without a User-Agent.
        headers: { 'User-Agent': 'E-Harmony (HarmonyOS)' },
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
    if (!canIUse('SystemCapability.Request.FileTransferAgent') || this.finishing) return;
    if (this.task) {
      await this.refresh(this.task);
      return;
    }
    if (this.dir) return;
    const modelId = this.pending(context.filesDir);
    if (!modelId || !this.acquire(context.filesDir, modelId)) return;
    try {
      const id = await fileIo.readText(this.temp + '.id');
      if (!id || id.length > 128) {
        await this.finish(false, '下载记录不完整，请重新下载');
        return;
      }
      const info = await request.agent.show(id);
      // A restored marker must never attach to or remove an unrelated task.
      if (info.title !== this.title() || info.action !== request.agent.Action.DOWNLOAD ||
        (info.saveas && info.saveas !== this.temp)) {
        await this.finish(false, '下载记录已失效，请重试');
        return;
      }
      this.tid = id;
      if (await this.checkTerminal(info)) return;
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
      if (this.task !== task || this.finishing || await this.checkTerminal(current)) return;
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

  private async checkTerminal(info: request.agent.TaskInfo): Promise<boolean> {
    const state = info.progress.state;
    if (state === request.agent.State.COMPLETED) {
      await this.finish(true);
      return true;
    }
    if (state === request.agent.State.FAILED) {
      await this.finish(false, downloadFailure(0, info.faults));
      return true;
    }
    if (state === request.agent.State.REMOVED || state === request.agent.State.STOPPED) {
      await this.finish(false, '下载已中断，请重试或导入本地模型');
      return true;
    }
    return false;
  }

  private listen(task: request.agent.Task): void {
    this.task = task;
    this.update('正在连接魔搭…', true);
    // Do not log redirects or response headers, which may contain signed URLs.
    const response = new TransferResponse();
    task.on('response', (value: request.agent.HttpResponse) => { response.status = value.statusCode; });
    task.on('faultOccur', (value: request.agent.Faults) => { response.fault = value; });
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
      if (this.task === task) void this.finish(false, '', response);
    });
    task.on('remove', () => {
      if (this.task === task) void this.finish(false);
    });
  }

  private waiting(task: request.agent.Task): void {
    const wifi = task.config.network === request.agent.Network.WIFI;
    this.update(wifi ? '等待可用的 Wi-Fi' : '等待可用网络', true, false, wifi ? task.tid : '');
  }

  // Network constraints are fixed at creation. Confirm that the same Wi-Fi
  // task is still waiting, then keep its lock through removal and replacement.
  async allowMobileData(context: common.UIAbilityContext, id: string, tid: string): Promise<void> {
    const task = this.task;
    if (!task || !tid || task.tid !== tid || this.waitingWifiTaskId !== tid || this.finishing ||
      this.dir !== context.filesDir || this.model.id !== id || task.config.network !== request.agent.Network.WIFI) return;
    let current: request.agent.TaskInfo;
    try {
      current = await request.agent.show(tid);
    } catch (_) {
      if (this.task === task && !this.finishing && this.waitingWifiTaskId === tid) {
        this.update('暂时无法确认任务状态，请重试', true, false, tid);
      }
      return;
    }
    // A resume event can arrive before show() returns an older snapshot.
    if (this.task !== task || this.finishing || this.waitingWifiTaskId !== tid) return;
    if (current.tid !== tid || current.title !== this.title() || current.action !== request.agent.Action.DOWNLOAD ||
      (current.saveas && current.saveas !== this.temp)) return;
    if (current.progress.state !== request.agent.State.WAITING) {
      if (!await this.checkTerminal(current)) this.progress(task, current.progress);
      return;
    }
    this.finishing = true;
    this.update('正在切换下载网络…');
    try {
      await request.agent.remove(tid);
      await unlinkIfPresent(this.temp + '.id');
    } catch (_) {
      // Leave the record for restore() if the service may still be writing.
      this.release('未能切换下载网络，请重新打开模型管理后重试');
      return;
    }
    this.task = undefined;
    this.tid = '';
    this.percent = 0;
    this.finishing = false;
    this.update('正在准备下载…');
    await this.createTask(context, false);
  }

  private progress(task: request.agent.Task, value: request.agent.Progress): void {
    if (this.task !== task || this.finishing) return;
    if (value.processed > this.model.bytes) {
      void this.finish(false, '文件大小异常，请重试或导入本地模型');
      return;
    }
    this.percent = Math.min(99, Math.floor(100 * value.processed / this.model.bytes));
    if (value.state === request.agent.State.WAITING) {
      this.waiting(task);
    } else if (value.state === request.agent.State.PAUSED) {
      this.update('下载已暂停 · ' + this.percent + '%', true, true);
    } else {
      this.update('正在下载' + this.model.title + ' · ' + this.percent + '%', true);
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

  private async finish(verify: boolean, message: string = '', failure?: TransferResponse): Promise<void> {
    if (!this.dir || this.finishing) return;
    this.finishing = true;
    if (verify) this.percent = 100;
    this.update(verify ? '正在校验模型…' : '正在清理下载…');
    if (failure) {
      // Failure and response callbacks can arrive out of order. Read the
      // service's cause before remove() makes the task unavailable.
      if (failure.status < 400 && this.tid) {
        try {
          const info = await request.agent.show(this.tid);
          if (info.progress.state === request.agent.State.FAILED) failure.fault = failure.fault ?? info.faults;
        } catch (_) {}
      }
      message = downloadFailure(failure.status, failure.fault);
    }
    if (verify) {
      try {
        if (await publishMangaModel(this.temp, this.dir, this.model.id)) {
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
