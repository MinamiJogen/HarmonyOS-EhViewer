import { fileIo } from '@kit.CoreFileKit';
import { LocalGalleryRecord } from '../../models/LocalModels';
import { mangaImageKey } from './MangaCache';
import { fineImageGroups, fineNeedsFiles, FINE_LINK_LIMIT } from './FineFiles';
import { finePageWeight } from './FineThumbnails';
import { FineJob, finePlan } from './FinePlan';

export interface FineHost {
  path: (record: LocalGalleryRecord, index: number) => string;
  ids: (record: LocalGalleryRecord) => string[];
}

async function sourceInfo(path: string, index: number): Promise<fileIo.Stat> {
  try {
    const stat = await fileIo.lstat(path);
    if (stat.isFile() && stat.size > 0) return stat;
  } catch (_) {}
  throw new Error('找不到已下载的第 ' + (index + 1) + ' 页，请先在下载中修复画廊');
}

// The download manager is the only source. Keep the downloaded bytes, including
// original-resolution images, and never fetch a substitute from the reader.
export async function fineSources(job: FineJob, host: FineHost, base: FineJob | undefined,
  report: (index: number) => void): Promise<void> {
  const record = job.record;
  const ids = host.ids(record).slice();
  const sizes: number[] = [];
  const stamps: number[] = [];
  for (let i = 0; i < record.pages; i++) {
    if (job.state !== 'active') return;
    report(i);
    const path = host.path(record, i);
    const stat = await sourceInfo(path, i);
    sizes.push(stat.size);
    stamps.push(stat.mtime);
    if (!ids[i]) {
      const hash = await mangaImageKey(path.startsWith('file://') ? path : 'file://' + path);
      if (hash) ids[i] = 'sha256-' + hash;
    }
  }
  finePlan(job, ids, base);
  for (let i = 0; i < job.sheets.length; i++) {
    job.sheets[i].bytes = sizes[i];
    job.sheets[i].mtime = stamps[i];
  }
}

export async function finePaths(job: FineJob, host: FineHost, indices: number[]): Promise<string[]> {
  const paths: string[] = [];
  for (const index of indices) {
    const sheet = job.sheets[index];
    const path = host.path(job.record, index);
    const stat = await sourceInfo(path, index);
    if (sheet.bytes !== stat.size || sheet.mtime !== stat.mtime) {
      throw new Error('第 ' + (index + 1) + ' 页的文件已变化，请终止任务并重新确认精翻');
    }
    paths.push(path);
  }
  return paths;
}

// A repaired download has a new timestamp. Accept it for local rendering
// only if the download index (or the original content digest) still agrees.
// Network submissions continue to use the strict snapshot in finePaths.
export async function fineLetterPath(job: FineJob, host: FineHost, index: number): Promise<string> {
  const sheet = job.sheets[index];
  const path = host.path(job.record, index);
  const stat = await sourceInfo(path, index);
  if (sheet.bytes === stat.size && sheet.mtime === stat.mtime) return path;
  if (sheet.bytes === stat.size && sheet.imageId) {
    const current = sheet.imageId.startsWith('sha256-') ?
      'sha256-' + await mangaImageKey(path.startsWith('file://') ? path : 'file://' + path) : host.ids(job.record)[index];
    if (current === sheet.imageId) {
      sheet.mtime = stat.mtime;
      return path;
    }
  }
  throw new Error('第 ' + (index + 1) + ' 页与精翻时的原图不符，请恢复原下载后重试嵌字');
}

export interface FineUploadPlan {
  count: number;
  files: boolean;
  waves: boolean;
}

// Only inspect local headers before consent. The worker verifies the actual
// downloads again and cannot escalate a private submission to public URLs.
export async function fineUploadPlan(record: LocalGalleryRecord, host: FineHost, base?: FineJob,
  context?: number): Promise<FineUploadPlan> {
  const reused = new Set<string>();
  if (base?.state === 'done' && base.record.site === record.site) {
    for (const sheet of base.sheets) {
      if (sheet.done && sheet.imageId) reused.add(sheet.imageId);
    }
  }
  const ids = host.ids(record);
  const indices: number[] = [];
  const paths: string[] = [];
  const sizes: number[] = [];
  for (let index = 0; index < record.pages; index++) {
    if (ids[index] && reused.has(ids[index])) continue;
    const path = host.path(record, index);
    const stat = await sourceInfo(path, index);
    if (reused.size && !ids[index]) {
      const hash = await mangaImageKey(path.startsWith('file://') ? path : 'file://' + path);
      if (hash && reused.has('sha256-' + hash)) continue;
    }
    indices.push(index);
    paths.push(path);
    sizes.push(stat.size);
  }
  const weights: number[] = [];
  for (let i = 0; i < paths.length; i++) weights.push(await finePageWeight(paths[i], indices[i]));
  const count = fineImageGroups(indices, paths, sizes, weights, undefined, context).length;
  return { count, files: fineNeedsFiles(sizes, weights, context), waves: indices.length > FINE_LINK_LIMIT };
}
