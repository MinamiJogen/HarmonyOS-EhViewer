import { image } from '@kit.ImageKit';
import { fileIo } from '@kit.CoreFileKit';
import { taskpool } from '@kit.ArkTS';
import { imageSuperResolution, visionBase } from '@kit.CoreVisionKit';
import colorSpaceManager from '@ohos.graphics.colorSpaceManager';
import fileUri from '@ohos.file.fileuri';
import { copyReaderLayout, ReaderLayout } from './ReaderLayout';
import { filterReaderPixels } from './ReaderPixelFilter';

// Fractions of the whole page before cropping, independent of decode and SR resolution.
export interface ReaderArtCrop {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface FilteredBitmap {
  bitmap: image.PixelMap;
  crop?: ReaderArtCrop;
}

export interface ReaderArtResult extends FilteredBitmap {
  hdr: boolean;
  // The display size at 100% excludes changes in decoding or SR resolution.
  naturalWidth: number;
  naturalHeight: number;
}

export function readerEffectsEnabled(value: ReaderLayout): boolean {
  return value.crop || value.superResolution || value.hdr || value.sharpness !== 0;
}

// SDR stays on the display path. Apply the same gain and contrast pivot as
// filterReaderPixels, with the RGB offset expressed relative to full alpha.
export function readerToneFilter(value: ReaderLayout, hdr: boolean = false): ColorFilter | undefined {
  if (hdr || (value.brightness === 0 && value.contrast === 0 && value.exposure === 0)) return undefined;
  const slope = 1 + value.contrast / 100;
  const gain = Math.pow(2, value.exposure / 100) * slope;
  const bias = (value.brightness * 1.5 + (1 - slope) * 127.5) / 255;
  return new ColorFilter([
    gain, 0, 0, bias, 0,
    0, gain, 0, bias, 0,
    0, 0, gain, bias, 0,
    0, 0, 0, 1, 0
  ]);
}

export function readerImagePath(uri: string): string {
  if (!uri.startsWith('file://')) return uri;
  return new fileUri.FileUri(uri).path;
}

export async function releaseReaderMap(bitmap?: image.PixelMap): Promise<void> {
  if (bitmap) {
    try { await bitmap.release(); } catch (_) {}
  }
}

async function filterMap(bitmap: image.PixelMap, value: ReaderLayout): Promise<FilteredBitmap> {
  const info = bitmap.getImageInfoSync();
  const w = info.size.width;
  const h = info.size.height;
  if (w * h > 8000000) throw new Error('图片过大');
  const bgra = info.pixelFormat === image.PixelMapFormat.BGRA_8888;
  if (!bgra && info.pixelFormat !== image.PixelMapFormat.RGBA_8888) {
    await bitmap.convertPixelFormat(image.PixelMapFormat.RGBA_8888);
  }
  const input = new ArrayBuffer(4 * w * h);
  await bitmap.readPixelsToBuffer(input);
  // Only bake the tonal adjustment before converting to HLG. This also
  // keeps a failed HDR attempt from applying it twice on the SDR fallback.
  const job = new taskpool.Task(filterReaderPixels, input, w, h, value.crop,
    value.hdr ? value.brightness : 0, value.hdr ? value.contrast : 0,
    value.hdr ? value.exposure : 0, value.sharpness, value.hdr, bgra, value.crop);
  const result = await taskpool.execute(job) as ArrayBuffer;
  const size = new Uint32Array(result, 0, value.crop ? 4 : 2);
  const format = value.hdr ? image.PixelMapFormat.RGBA_1010102 : image.PixelMapFormat.RGBA_8888;
  const output = await image.createPixelMapUsingAllocator(result.slice(size.byteLength), {
    size: { width: size[0], height: size[1] }, srcPixelFormat: format, pixelFormat: format
  }, value.hdr ? image.AllocatorType.DMA : image.AllocatorType.SHARE_MEMORY);
  if (value.hdr) {
    try {
      output.setColorSpace(colorSpaceManager.create(colorSpaceManager.ColorSpace.BT2020_HLG));
      await output.setMetadata(image.HdrMetadataKey.HDR_METADATA_TYPE, image.HdrMetadataType.ALTERNATE);
      if (!output.getImageInfoSync().isHdr) throw new Error('HDR 标记未生效');
    } catch (e) {
      await releaseReaderMap(output);
      throw new Error('设备无法生成 HDR 图像');
    }
  }
  const crop: ReaderArtCrop | undefined = value.crop && (size[0] !== w || size[1] !== h) ? {
    left: size[2] / w, top: size[3] / h, width: size[0] / w, height: size[1] / h
  } : undefined;
  return { bitmap: output, crop };
}

// Limit parallel high-memory work even while the user is swiping rapidly.
let artTail: Promise<void> = Promise.resolve();

export async function prepareReaderArt(uri: string, options: ReaderLayout, stillVisible: () => boolean,
  status: (value: string) => void): Promise<ReaderArtResult | undefined> {
  let result: ReaderArtResult | undefined = undefined;
  const run = artTail.then(async (): Promise<void> => {
    if (!stillVisible()) return;
    let bitmap: image.PixelMap | undefined = undefined;
    let output: image.PixelMap | undefined = undefined;
    let file: fileIo.File | undefined = undefined;
    let source: image.ImageSource | undefined = undefined;
    let analyzer: imageSuperResolution.ImageSRAnalyzer | undefined = undefined;
    try {
      // ImageSource's string overload only accepts sandbox paths. Keep the
      // granted URI intact for public Downloads and hold its fd until release.
      file = await fileIo.open(uri.startsWith('file://docs/') ? uri : readerImagePath(uri), fileIo.OpenMode.READ_ONLY);
      source = image.createImageSource(file.fd);
      if (!source) throw new Error('无法打开本页图像');
      if (await source.getFrameCount() > 1) {
        status('动图保持原样');
        return;
      }
      const info = await source.getImageInfo();
      const w = info.size.width;
      const h = info.size.height;
      const adjustments = options.sharpness !== 0;
      const needsFilter = options.crop || adjustments;
      const ratio = Math.min(1, 8192 / Math.max(w, h), Math.sqrt(5000000 / (w * h)));
      // Fit common 1200x1800 and 1440x2160 pages into the same memory budget.
      // Never show an SR result that is smaller than the source.
      const srRatio = Math.min(1, 2047 / Math.max(w, h), Math.sqrt(1800000 / (w * h)));
      const srSize = Math.min(w, h) * srRatio > 16 && srRatio >= 0.65;
      let upscaled = false;
      if (options.superResolution && !srSize) status('超出超分处理范围，保留原清晰度');
      if (options.superResolution && srSize) {
        if (canIUse('SystemCapability.AI.Vision.VisionBase')) {
          try {
            bitmap = await source.createPixelMap({
              desiredSize: { width: Math.floor(w * srRatio), height: Math.floor(h * srRatio) },
              desiredPixelFormat: image.PixelMapFormat.RGBA_8888
            });
            if (!stillVisible()) return;
            analyzer = await imageSuperResolution.ImageSRAnalyzer.create();
            if (!stillVisible()) return;
            const input: visionBase.ImageData = { pixelMap: bitmap };
            const request: visionBase.Request = { inputData: input };
            const enhanced = (await analyzer.process(request)).pixelMap;
            if (enhanced) {
              const previous = bitmap;
              bitmap = enhanced;
              if (previous !== enhanced) await releaseReaderMap(previous);
              const size = bitmap.getImageInfoSync().size;
              upscaled = size.width > w && size.height > h && size.width * size.height <= 8000000;
            }
            if (!upscaled) status('超分未提高分辨率，保留原清晰度');
          } catch (_) {
            status('超分暂不可用，保留原清晰度');
          }
        } else {
          status('设备暂不支持超分');
        }
      }
      if (!stillVisible()) return;
      if (!upscaled || !bitmap) {
        if (!needsFilter && !options.hdr) return;
        await releaseReaderMap(bitmap);
        bitmap = undefined;
        bitmap = await source.createPixelMap({
          desiredSize: { width: Math.max(1, Math.round(w * ratio)), height: Math.max(1, Math.round(h * ratio)) },
          desiredPixelFormat: image.PixelMapFormat.RGBA_8888
        });
      }
      if (!stillVisible()) return;
      const before = bitmap.getImageInfoSync().size;
      let hdr = options.hdr;
      let filtered: FilteredBitmap | undefined = undefined;
      if (hdr || needsFilter) {
        try {
          filtered = await filterMap(bitmap, options);
        } catch (_) {
          if (!stillVisible()) return;
          if (hdr) {
            hdr = false;
            status('HDR 不可用，已返回标准动态范围');
            if (needsFilter) {
              const fallback = copyReaderLayout(options);
              fallback.hdr = false;
              filtered = await filterMap(bitmap, fallback);
            }
          } else if (upscaled) {
            status('当前图像不支持其他调节');
          } else {
            status('当前图像不支持此增强，显示原图');
          }
        }
      }
      output = filtered?.bitmap;
      if (!stillVisible()) return;
      if (!output && upscaled) output = await bitmap.clone();
      if (!output) return;
      const after = output.getImageInfoSync().size;
      if (options.crop && before.width === after.width && before.height === after.height) {
        status('本页未检测到可裁切的黑白边');
        if (!upscaled && !adjustments && !hdr) return;
      }
      result = {
        bitmap: output, hdr: hdr, crop: filtered?.crop,
        naturalWidth: w * after.width / before.width,
        naturalHeight: h * after.height / before.height
      };
      output = undefined;
    } catch (_) {
      status('图像增强不可用，显示原图');
    } finally {
      await releaseReaderMap(output);
      await releaseReaderMap(bitmap);
      if (canIUse('SystemCapability.AI.Vision.VisionBase') && analyzer) await analyzer.destroy().catch(() => {});
      if (source) await source.release().catch(() => {});
      if (file) await fileIo.close(file).catch(() => {});
    }
  });
  artTail = run.catch(() => {});
  await run;
  return result;
}
