import { zlib } from '@kit.BasicServicesKit';
import { fileIo } from '@kit.CoreFileKit';

const LAYER_JOB_ID: RegExp = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

function layerRoot(filesDir: string, id: string): string {
  if (!LAYER_JOB_ID.test(id) || !filesDir.startsWith('/') || filesDir.length < 2 ||
    filesDir.includes('//') || filesDir.includes('\\') || filesDir.includes('\0') ||
    filesDir.split('/').some((part: string) => part === '..' || part === '.')) {
    throw new Error('精翻图层路径无效');
  }
  return filesDir.replace(/\/$/, '') + '/grok-batch-translations';
}

export function fineLayerPath(filesDir: string, id: string, index: number): string {
  if (!Number.isSafeInteger(index) || index < 0) throw new Error('精翻图层页码无效');
  return layerRoot(filesDir, id) + '/' + id + '.layers/' + index + '.png';
}

// The queue owns the root. Never follow a symlink when opening or removing
// an individual job's layer directory.
function layerDirectory(filesDir: string, id: string, create: boolean): string {
  const root = layerRoot(filesDir, id);
  if (!fileIo.accessSync(root)) return '';
  if (!fileIo.lstatSync(root).isDirectory()) throw new Error('精翻存储目录无效');
  const dir = root + '/' + id + '.layers';
  if (!fileIo.accessSync(dir)) {
    if (!create) return '';
    fileIo.mkdirSync(dir);
  }
  if (!fileIo.lstatSync(dir).isDirectory()) throw new Error('精翻图层目录无效');
  return dir;
}

function validLayerSize(size: number): boolean {
  return Number.isSafeInteger(size) && size >= 58 && size <= 24 * 1024 * 1024;
}

// Dimensions follow the backdrop decode cap. The first chunk following
// IHDR must leave room for at least the IEND trailer.
function validLayerHeader(data: DataView, size: number): boolean {
  if (data.getUint32(0) !== 0x89504e47 || data.getUint32(4) !== 0x0d0a1a0a ||
    data.getUint32(8) !== 13 || data.getUint32(12) !== 0x49484452 || data.getUint32(33) > size - 57) return false;
  const width = data.getUint32(16);
  const height = data.getUint32(20);
  return width > 0 && height > 0 && width <= 3072 && height <= 3072 && width * height <= 3500000;
}

// Verify the compressed chunks once, before committing the page.
async function validLayerPng(png: ArrayBuffer, active: () => boolean): Promise<boolean> {
  if (!validLayerSize(png.byteLength)) return false;
  const data = new DataView(png);
  if (!validLayerHeader(data, png.byteLength)) return false;
  const checksum = zlib.createChecksumSync();
  let pixels = false;
  let pos = 8;
  for (let n = 0; pos + 12 <= png.byteLength && n < 4096; n++) {
    const length = data.getUint32(pos);
    const type = data.getUint32(pos + 4);
    const end = pos + 8 + length;
    if (!active() || end + 4 > png.byteLength || (pos > 8 && type === 0x49484452)) return false;
    const crc = await checksum.crc32(0, png.slice(pos + 4, end));
    if ((crc >>> 0) !== data.getUint32(end)) return false;
    if (type === 0x49444154 && length) pixels = true; // IDAT
    if (type === 0x49454e44) return pixels && length === 0 && end + 4 === png.byteLength;
    pos = end + 4;
  }
  return false;
}

export async function writeFineLayer(filesDir: string, id: string, index: number, png: ArrayBuffer,
  active: () => boolean): Promise<void> {
  const path = fineLayerPath(filesDir, id, index);
  const temp = path + '.tmp';
  if (!await validLayerPng(png, active) || !active()) throw new Error('精翻图层未生成或不完整');
  if (!layerDirectory(filesDir, id, true)) throw new Error('未找到精翻存储目录');
  try {
    const file = await fileIo.open(temp, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY |
      fileIo.OpenMode.TRUNC | fileIo.OpenMode.NOFOLLOW);
    try {
      if (!active() || await fileIo.write(file.fd, png, { length: png.byteLength }) !== png.byteLength) {
        throw new Error();
      }
      await fileIo.fsync(file.fd);
    } finally {
      await fileIo.close(file);
    }
    // No await between the last liveness check and publishing the page.
    if (!active()) throw new Error();
    fileIo.renameSync(temp, path);
  } catch (_) {
    try { fileIo.unlinkSync(temp); } catch (_) {}
    throw new Error('精翻图层保存失败，请检查设备存储空间');
  }
}

export async function hasFineLayer(filesDir: string, id: string, index: number): Promise<boolean> {
  try {
    const path = fineLayerPath(filesDir, id, index);
    if (!layerDirectory(filesDir, id, false)) return false;
    const file = await fileIo.open(path, fileIo.OpenMode.READ_ONLY | fileIo.OpenMode.NOFOLLOW | fileIo.OpenMode.NONBLOCK);
    try {
      const stat = await fileIo.stat(file.fd);
      if (!stat.isFile() || !validLayerSize(stat.size)) return false;
      // Only 53 bytes per existing page on resume, irrespective of resolution.
      const head = new ArrayBuffer(41);
      if (await fileIo.read(file.fd, head) !== head.byteLength || !validLayerHeader(new DataView(head), stat.size)) return false;
      const tail = new ArrayBuffer(12);
      fileIo.lseek(file.fd, stat.size - tail.byteLength);
      if (await fileIo.read(file.fd, tail) !== tail.byteLength) return false;
      const end = new DataView(tail);
      return end.getUint32(0) === 0 && end.getUint32(4) === 0x49454e44 && end.getUint32(8) === 0xae426082;
    } finally {
      await fileIo.close(file);
    }
  } catch (_) {
    return false;
  }
}

export function removeFineLayers(filesDir: string, id: string): void {
  const dir = layerDirectory(filesDir, id, false);
  if (dir) fileIo.rmdirSync(dir);
}
