import { util } from '@kit.ArkTS';
import { fileIo } from '@kit.CoreFileKit';

// 17 MiB becomes about 23.77 MB in base64, leaving space in the 25 MB batch
// request for the prompt, schema, gallery metadata and per-image JSON fields.
const MAX_GROUP_BYTES: number = 17 * 1024 * 1024;
// Local estimate for images and translation output. Keep headroom for the
// gallery notes, neighbouring pages and differences in visual tokenisation.
function fineTokenBudget(context?: number): number {
  return context && Number.isSafeInteger(context) && context > 0 ? Math.floor(0.8 * context) : 400000;
}
const MAX_IMAGE_BYTES: number = 25 * 1024 * 1024;
export const FINE_LINK_LIMIT: number = 1000;

function validateImages(indices: number[], paths: string[]): void {
  if (indices.length !== paths.length || new Set<number>(indices).size !== indices.length) {
    throw new Error('精翻图片页码缺失或重复');
  }
  for (let i = 0; i < indices.length; i++) {
    const index = indices[i];
    if (!Number.isSafeInteger(index) || index < 0) throw new Error('精翻图片页码无效');
    if (!paths[i] || !/\.(jpe?g|png|webp)$/i.test(paths[i])) {
      throw new Error('第 ' + (index + 1) + ' 页格式不支持，精翻只接受 JPEG、PNG 和 WebP 原图');
    }
  }
}

function validateSize(index: number, size: number): void {
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error('第 ' + (index + 1) + ' 页大小无效，请检查下载文件');
  if (size > MAX_IMAGE_BYTES) {
    throw new Error('第 ' + (index + 1) + ' 页超过 Grok 单张图片 25 MiB 限制，无法原样上传。已保留原图');
  }
}

// The inline ceiling is a transport decision. Once the images are hosted
// the request only contains URLs, so bytes no longer determine its splits.
export function fineNeedsFiles(sizes: number[], weights: number[], context?: number): boolean {
  return sizes.reduce((n: number, size: number) => n + size, 0) > MAX_GROUP_BYTES ||
    weights.reduce((n: number, cost: number) => n + cost, 0) > fineTokenBudget(context);
}

export function fineImageGroups(indices: number[], paths: string[], sizes: number[],
  weights: number[], limit?: number, context?: number): number[][] {
  const budget = fineTokenBudget(context);
  if (indices.length !== sizes.length) throw new Error('精翻图片大小记录缺失');
  if (indices.length !== weights.length) throw new Error('精翻图片尺寸记录缺失');
  validateImages(indices, paths);
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error('精翻分组大小无效');
  const groups: number[][] = [];
  let group: number[] = [];
  let tokens = 0;
  for (let i = 0; i < indices.length; i++) {
    validateSize(indices[i], sizes[i]);
    if (!Number.isSafeInteger(weights[i]) || weights[i] <= 0) {
      throw new Error('第 ' + (indices[i] + 1) + ' 页尺寸记录无效');
    }
    // Keep the longest fitting prefix. An exceptional single page can
    // still be tried by itself because the visual token count is an estimate.
    if (group.length && (group.length >= Math.min(limit ?? FINE_LINK_LIMIT, FINE_LINK_LIMIT) ||
      tokens + weights[i] > budget)) {
      groups.push(group);
      group = [];
      tokens = 0;
    }
    group.push(indices[i]);
    tokens += weights[i];
  }
  if (group.length) groups.push(group);
  return groups;
}

// A download can have a generic .jpg suffix. Read the format from its bytes.
function imageMime(b: Uint8Array): string {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 &&
    b[4] === 13 && b[5] === 10 && b[6] === 26 && b[7] === 10) return 'image/png';
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return '';
}

async function readImage(path: string, remaining: number, active: () => boolean): Promise<Uint8Array> {
  const input = await fileIo.open(path, fileIo.OpenMode.READ_ONLY | fileIo.OpenMode.NOFOLLOW);
  try {
    const before = await fileIo.stat(input.fd);
    const size = before.size;
    if (!before.isFile() || !Number.isSafeInteger(size) || size < 1 || size > remaining) throw new Error();
    const bytes = new Uint8Array(size);
    const chunk = new ArrayBuffer(Math.min(size, 256 * 1024));
    try {
      let pos = 0;
      while (pos < size) {
        if (!active()) throw new Error();
        const length = Math.min(chunk.byteLength, size - pos);
        const count = await fileIo.read(input.fd, chunk, { length });
        if (count <= 0 || count > length) throw new Error();
        bytes.set(new Uint8Array(chunk, 0, count), pos);
        pos += count;
      }
      const after = await fileIo.stat(input.fd);
      if (after.size !== size || after.mtime !== before.mtime || !active()) throw new Error();
      return bytes;
    } catch (_) {
      bytes.fill(0);
      throw new Error();
    } finally {
      new Uint8Array(chunk).fill(0);
    }
  } finally {
    await fileIo.close(input);
  }
}

export async function fineImageInputs(paths: string[], indices: number[], active: () => boolean,
  progress: (done: number, total: number) => void): Promise<string[]> {
  validateImages(indices, paths);
  if (!indices.length) throw new Error('精翻每组至少需要 1 页图片');
  const images: string[] = [];
  const encoder = new util.Base64Helper();
  let remaining = MAX_GROUP_BYTES;
  for (let i = 0; i < paths.length; i++) {
    if (!active()) throw new Error('已停止读取精翻图片');
    const label = '第 ' + (indices[i] + 1) + ' 页';
    let bytes: Uint8Array;
    try {
      bytes = await readImage(paths[i], remaining, active);
    } catch (_) {
      if (!active()) throw new Error('已停止读取精翻图片');
      throw new Error(label + '读取失败，请检查下载文件及单组 17 MiB 限制');
    }
    try {
      const mime = imageMime(bytes);
      if (!mime) throw new Error(label + '内容不是有效的 JPEG、PNG 或 WebP 图片');
      remaining -= bytes.byteLength;
      try {
        images.push('data:' + mime + ';base64,' + await encoder.encodeToString(bytes));
      } catch (_) {
        throw new Error(label + '编码失败，请检查设备可用内存');
      }
    } finally {
      bytes.fill(0);
    }
    progress(i + 1, paths.length);
  }
  if (!active()) throw new Error('已停止读取精翻图片');
  return images;
}

export interface FineOriginal {
  data: Uint8Array;
  mime: string;
}

export async function fineOriginal(path: string, index: number, size: number,
  active: () => boolean): Promise<FineOriginal> {
  const label = '第 ' + (index + 1) + ' 页';
  validateSize(index, size);
  let bytes: Uint8Array;
  try {
    bytes = await readImage(path, size, active);
  } catch (_) {
    throw new Error(label + '读取失败，请检查下载文件');
  }
  const mime = imageMime(bytes);
  if (!mime || bytes.byteLength !== size) {
    bytes.fill(0);
    throw new Error(label + '原图已变化或格式不受支持');
  }
  return { data: bytes, mime };
}
