import { util } from '@kit.ArkTS';
import { fineOriginal } from './FineFiles';
import { FineJob, FineAsset } from './FinePlan';
import { FineHost, finePaths } from './FineSource';
import { uploadFineImage, publishFineImage, removeFineImage } from './FineBatchApi';

// Give queued requests a full day to fetch their inputs. Only refresh files
// that have not been submitted, never change a link in an accepted request.
const MIN_LINK_LIFE: number = 24 * 60 * 60 * 1000;

async function discard(key: string, file: FineAsset): Promise<boolean> {
  if (file.expiresAt <= Date.now()) return true;
  try {
    await removeFineImage(key, file.id);
    return true;
  } catch (_) {
    // Both the private upload and its link have an enforced server TTL.
    return false;
  }
}

// Run after confirmed results/cancellation. Callers pass only the original
// credential and must not submit new work for these indices while cleaning.
export async function releaseFineImages(job: FineJob, key: string, indices: number[]): Promise<void> {
  if (!job.allowFiles || !indices.length) return;
  let cursor = 0;
  const clean = async (): Promise<void> => {
    while (cursor < indices.length) {
      const sheet = job.sheets[indices[cursor++]];
      const file = sheet?.asset;
      if (file && await discard(key, file) && sheet.asset === file) sheet.asset = undefined;
    }
  };
  await Promise.all([clean(), clean(), clean(), clean()]);
}

interface HostUpload {
  job: FineJob;
  host: FineHost;
  key: string;
  active: () => boolean;
  save: () => void;
}

async function hostOne(upload: HostUpload, index: number, progress: (fraction: number) => void): Promise<string> {
  const job = upload.job;
  const sheet = job.sheets[index];
  const key = upload.key;
  const label = '第 ' + (index + 1) + ' 页';
  // An interrupted upload may have an existing file but no confirmed link.
  // Calling public-url again for that ID returns the same active URL.
  for (let attempt = 0; attempt < 2 && upload.active(); attempt++) {
    let file = sheet.asset;
    if (file && file.expiresAt < Date.now() + MIN_LINK_LIFE) {
      if (!await discard(key, file)) throw new Error(label + '临时图片即将过期，清理失败，请重试');
      sheet.asset = undefined;
      file = undefined;
    }
    if (!file) {
      const paths = await finePaths(job, upload.host, [index]);
      if (!upload.active()) return '';
      const original = await fineOriginal(paths[0], index, sheet.bytes, upload.active);
      try {
        if (!upload.active()) return '';
        const ext = original.mime === 'image/png' ? '.png' : original.mime === 'image/webp' ? '.webp' : '.jpg';
        const receipt = await uploadFineImage(key, util.generateRandomUUID() + ext, original.mime, original.data.buffer as ArrayBuffer,
          (sent: number, total: number): void => {
            if (total > 0 && upload.active()) progress(Math.min(0.9, 0.9 * sent / total));
          });
        file = { id: receipt.id, expiresAt: receipt.expiresAt };
      } finally {
        original.data.fill(0);
      }
      if (!upload.active()) {
        await discard(key, file);
        return '';
      }
      // Checkpoint each private file *before* making it publicly reachable.
      sheet.asset = file;
      try { upload.save(); } catch (error) {
        sheet.asset = undefined;
        await discard(key, file);
        throw error as Error;
      }
    }
    if (!upload.active()) return '';
    await finePaths(job, upload.host, [index]);
    if (!upload.active()) return '';
    try {
      const link = await publishFineImage(key, file.id);
      if (link.expiresAt <= file.expiresAt && link.expiresAt >= Date.now() + MIN_LINK_LIFE) return link.url;
    } catch (error) {
      if ((error as Error).name !== 'FineImageExpired') throw error as Error;
    }
    if (!await discard(key, file)) throw new Error(label + '临时链接已失效，请重试清理');
    sheet.asset = undefined;
    upload.save();
  }
  throw new Error(label + '临时链接有效期不足，未提交翻译');
}

export async function fineHostedImages(job: FineJob, host: FineHost, key: string, indices: number[],
  active: () => boolean, save: () => void, progress: (done: number, fraction: number) => void): Promise<string[]> {
  if (!job.allowFiles || job.route !== 'files') throw new Error('请先确认使用 Grok Files 临时公开链接');
  const urls = new Array<string>(indices.length);
  let cursor = 0;
  let done = 0;
  let inFlight = 0;
  let failure: Error | undefined;
  const live = (): boolean => !failure && active();
  const upload: HostUpload = { job, key, host, active: live, save };
  const worker = async (): Promise<void> => {
    while (live() && cursor < indices.length) {
      const pos = cursor++;
      try {
        let partial = 0;
        const url = await hostOne(upload, indices[pos], (fraction: number) => {
          if (fraction <= partial) return;
          inFlight += fraction - partial;
          partial = fraction;
          progress(done, inFlight);
        });
        if (!live()) return;
        urls[pos] = url;
        inFlight = Math.max(0, inFlight - partial);
        progress(++done, inFlight);
      } catch (error) {
        if (!failure) failure = error as Error;
      }
    }
  };
  // Don't let a failed sibling continue publishing after the queue has moved
  // on. Serialize very large originals to bound peak multipart memory use.
  if (indices.some((i: number) => job.sheets[i].bytes > 4 * 1024 * 1024)) await worker();
  else await Promise.all([worker(), worker(), worker()]);
  if (failure) throw failure;
  if (!active()) return [];
  if (done !== indices.length) throw new Error('部分图片上传中断，请继续上传');
  return urls;
}
