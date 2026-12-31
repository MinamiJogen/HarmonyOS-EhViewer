import { taskpool } from '@kit.ArkTS';
import { LengthMetricsUnit } from '@kit.ArkUI';
import { image } from '@kit.ImageKit';
import { distinctFineRegions } from './FineDuplicates';
import { prepareFinePage } from './FinePrepare';
import { MangaBackdrop } from './MangaBackdrop';
import { MangaRegion } from './MangaRegions';
import { mangaLabels } from './MangaTypeset';

// Render at decoded page resolution. The reader applies its own crop, zoom
// and tone later. The original page itself never goes into this PNG.
@Concurrent
async function drawFinePng(width: number, height: number, rows: MangaRegion[], layer: MangaBackdrop): Promise<ArrayBuffer> {
  const labels = mangaLabels(distinctFineRegions(rows), width / height, width, height);
  if (!labels.length) throw new Error('译文为空');
  const canvas = new OffscreenCanvas(width, height, LengthMetricsUnit.PX);
  let frame: image.PixelMap | undefined;
  try {
    const ctx = canvas.getContext('2d', new RenderingContextSettings(true));
    if (!ctx) throw new Error('无法创建嵌字画布');
    if (layer.bitmap) ctx.drawImage(layer.bitmap, 0, 0, width, height);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    // Stroke every outline first so neighbouring glyphs never erase one another.
    for (const label of labels) {
      const style = layer.styles[label.sourceIndex];
      if (style & 2) continue;
      ctx.font = '400 ' + label.size.toFixed(3) + 'px sans-serif';
      ctx.strokeStyle = (style & 1) ? '#171717' : '#FFFFFF';
      ctx.lineWidth = Math.max(0.45, label.size * 0.12);
      for (const run of label.runs) ctx.strokeText(run.text, run.x, run.y, run.maxWidth);
    }
    for (const label of labels) {
      ctx.fillStyle = (layer.styles[label.sourceIndex] & 1) ? '#FAFAFA' : '#151515';
      ctx.font = '400 ' + label.size.toFixed(3) + 'px sans-serif';
      for (const run of label.runs) ctx.fillText(run.text, run.x, run.y, run.maxWidth);
    }
    frame = ctx.getPixelMap(0, 0, width, height);
    const size = (await frame.getImageInfo()).size;
    if (size.width !== width || size.height !== height) throw new Error('嵌字图层尺寸异常');

    // Some drawing contexts can return a valid but empty PixelMap. Check
    // for foreground ink at the text, without reading a second full frame.
    let ink = false;
    for (const label of labels) {
      const run = label.runs.find(item => !!item.text.trim());
      if (!run) continue;
      const x = Math.max(0, Math.floor(run.x - run.maxWidth / 2));
      const y = Math.max(0, Math.floor(run.y - label.size));
      const w = Math.min(width, Math.ceil(run.x + run.maxWidth / 2)) - x;
      const h = Math.min(height, Math.ceil(run.y + label.size)) - y;
      if (w <= 0 || h <= 0) continue;
      const pixels = new Uint8Array(w * h * 4);
      await frame.readPixels({ pixels: pixels.buffer as ArrayBuffer, offset: 0, stride: w * 4,
        region: { x, y, size: { width: w, height: h } } });
      const light = !!(layer.styles[label.sourceIndex] & 1);
      for (let k = 0; k < pixels.length; k += 4) {
        if (pixels[k + 3] > 0 && (light ? pixels[k + 1] > 128 : pixels[k + 1] < 128)) {
          ink = true;
          break;
        }
      }
      if (ink) break;
    }
    if (!ink) throw new Error('嵌字图层为空');
    const packer = image.createImagePacker();
    try {
      return await packer.packToData(frame, { format: 'image/png', quality: 100 });
    } finally {
      await packer.release();
    }
  } finally {
    if (frame) {
      try { await frame.release(); } catch (_) {}
    }
    // Drop native canvas storage before the next page, even on an SDK error.
    canvas.width = 1;
    canvas.height = 1;
  }
}

export async function renderFineLayer(page: string, uri: string, filesDir: string, rows: MangaRegion[],
  language: string, active: () => boolean): Promise<ArrayBuffer> {
  let layer: MangaBackdrop | undefined;
  try {
    if (!rows.length || !active()) throw new Error();
    layer = await prepareFinePage(page, uri, filesDir, rows, language, [], active);
    const width = layer?.width;
    const height = layer?.height;
    const positions = layer?.positions;
    const vertical = layer?.vertical;
    if (!active() || !layer || !width || !height || !positions || !vertical ||
      positions.length !== rows.length * 4 || vertical.length !== rows.length || layer.styles.length !== rows.length ||
      (!layer.bitmap && layer.styles.some((style: number) => !!(style & 4)))) throw new Error();
    const styles = layer.styles;
    const resolved = rows.map((r: MangaRegion, i: number): MangaRegion => {
      return { x: positions[4 * i], y: positions[4 * i + 1], width: positions[4 * i + 2], height: positions[4 * i + 3],
        text: r.text, kind: r.kind, vertical: vertical[i], anchored: !!(styles[i] & 16) };
    });
    let bytes: ArrayBuffer;
    try {
      // Keep ownership here until the worker has finished reading the patch.
      layer.bitmap?.setTransferDetached(false);
      const task = new taskpool.Task(drawFinePng, width, height, resolved, layer);
      bytes = await taskpool.execute(task, taskpool.Priority.LOW) as ArrayBuffer;
    } catch (_) {
      // Some runtimes only expose the offscreen drawing context to the UI
      // thread. Reuse the same repair and keep image packing asynchronous.
      if (!active()) throw new Error();
      bytes = await drawFinePng(width, height, resolved, layer);
    }
    if (!active() || !(bytes instanceof ArrayBuffer) || !bytes.byteLength) throw new Error();
    return bytes;
  } catch (_) {
    throw new Error(active() ? '嵌字图层生成失败，请检查下载文件和可用内存后重试' : '已停止嵌字');
  } finally {
    if (layer?.bitmap) {
      try { await layer.bitmap.release(); } catch (_) {}
    }
  }
}
