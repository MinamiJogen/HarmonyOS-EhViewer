import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';

export interface FineThumbnail {
  url: string;
  weight: number;
  previewWeight: number;
}

// Planning heuristic only, not the provider's billing formula. Reserve more
// output tokens for translated regions than for context-only references.
function visualWeight(size: image.Size): number {
  if (!Number.isSafeInteger(size.width) || !Number.isSafeInteger(size.height) ||
    size.width <= 0 || size.height <= 0 || !Number.isSafeInteger(size.width * size.height)) throw new Error();
  return Math.ceil(size.width / 32) * Math.ceil(size.height / 32);
}

async function previewUrl(pixel: image.PixelMap): Promise<string> {
  const packer = image.createImagePacker();
  try {
    const bytes = new Uint8Array(await packer.packToData(pixel, { format: 'image/jpeg', quality: 80 }));
    try {
      if (!bytes.length) throw new Error();
      const encoder = new util.Base64Helper();
      return 'data:image/jpeg;base64,' + await encoder.encodeToString(bytes);
    } finally {
      bytes.fill(0);
    }
  } finally {
    await packer.release();
  }
}

function originalWeight(size: image.Size): number {
  return visualWeight(size) + 1024;
}

async function withPage<T>(path: string, read: (source: image.ImageSource) => Promise<T>): Promise<T> {
  const input = await fileIo.open(path, fileIo.OpenMode.READ_ONLY | fileIo.OpenMode.NOFOLLOW);
  try {
    const source = image.createImageSource(input.fd);
    try {
      return await read(source);
    } finally {
      await source.release();
    }
  } finally {
    await fileIo.close(input);
  }
}

// Plan the original image request from dimensions alone. A book that fits
// in one group never needs a PixelMap or a separate thumbnail upload.
export async function finePageWeight(path: string, index: number): Promise<number> {
  try {
    return await withPage<number>(path, async (source: image.ImageSource): Promise<number> => {
      return originalWeight((await source.getImageInfo()).size);
    });
  } catch (_) {
    throw new Error('第 ' + (index + 1) + ' 页读取图片尺寸失败，请检查下载文件');
  }
}

async function previewImage(source: image.ImageSource): Promise<FineThumbnail> {
  const original = (await source.getImageInfo()).size;
  const weight = originalWeight(original);
  const scale = Math.min(1, 960 / Math.max(original.width, original.height));
  // Request a scaled decode directly, avoiding a full-size PixelMap.
  const pixel = await source.createPixelMap({ desiredSize: {
    width: Math.max(1, Math.round(original.width * scale)),
    height: Math.max(1, Math.round(original.height * scale))
  } });
  try {
    const previewWeight = visualWeight((await pixel.getImageInfo()).size) + 64;
    const url = await previewUrl(pixel);
    return { url, weight, previewWeight };
  } finally {
    await pixel.release();
  }
}

export async function fineThumbnail(path: string, index: number): Promise<FineThumbnail> {
  try {
    return await withPage<FineThumbnail>(path, previewImage);
  } catch (_) {
    throw new Error('第 ' + (index + 1) + ' 页生成相邻参考图失败，请检查下载文件和设备可用内存');
  }
}
