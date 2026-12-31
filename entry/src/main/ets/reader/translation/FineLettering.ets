import { FineJob } from './FinePlan';
import { FineHost, fineLetterPath, finePaths } from './FineSource';
import { hasFineLayer, writeFineLayer } from './FineLayers';
import { renderFineLayer } from './FineRender';

// The committed PNG is the page checkpoint. Reconcile it in both directions:
// a kill can leave the JSON count behind, and a missing file must never be
// skipped merely because the last count included it. Textless pages need no
// image at all: their verified empty receipt already is the final result.
export async function letterFinePages(dir: string, job: FineJob, host: FineHost,
  active: () => boolean, report: (count: number) => void): Promise<void> {
  if (job.sheets.length !== job.record.pages) throw new Error('本地精翻页数与画廊不符');
  for (let i = 0; i < job.sheets.length; i++) {
    if (!active()) return;
    const sheet = job.sheets[i];
    if (!sheet.done || !Array.isArray(sheet.regions)) throw new Error('缺少第 ' + (i + 1) + ' 页译文');
    if (sheet.regions.length && !await hasFineLayer(dir, job.id, i)) {
      if (!active()) return;
      if ((job.lettered ?? 0) > i) report(i);
      const path = await fineLetterPath(job, host, i);
      if (!active()) return;
      const uri = path.startsWith('file://') ? path : 'file://' + path;
      let png: ArrayBuffer;
      try {
        png = await renderFineLayer(job.id + '/0/' + i, uri, dir, sheet.regions, job.record.language || '', active);
      } catch (_) {
        throw new Error('第 ' + (i + 1) + ' 页嵌字失败，请检查图片和可用内存后重试');
      }
      if (!active()) return;
      // A download can be replaced or removed while OCR is running.
      if ((await finePaths(job, host, [i]))[0] !== path) throw new Error('下载位置已变化，请重试嵌字');
      if (!active()) return;
      try {
        await writeFineLayer(dir, job.id, i, png, active);
      } catch (_) {
        throw new Error('第 ' + (i + 1) + ' 页嵌字图层保存失败，请检查本机存储空间后重试');
      }
    }
    if (!active()) return;
    if (i + 1 > (job.lettered ?? 0)) report(i + 1);
  }
}
