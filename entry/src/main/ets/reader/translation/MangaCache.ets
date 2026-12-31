import { util } from '@kit.ArkTS';
import { BusinessError } from '@kit.BasicServicesKit';
import { fileIo, hash } from '@kit.CoreFileKit';
import { cryptoFramework } from '@kit.CryptoArchitectureKit';
import { MangaRegion } from './MangaRegions';

const MAX_PAGE_BYTES: number = 256 * 1024;
const MAX_REGIONS: number = 256;
const MAX_TEXT_LENGTH: number = 720;
const IMAGE_KEY: RegExp = /^[0-9a-f]{64}$/;

export function mangaCacheRoot(filesDir: string): string {
  if (!filesDir.startsWith('/') || filesDir.length < 2 || filesDir.includes('\0') ||
    filesDir.includes('//') || filesDir.split('/').some((part: string) => part === '..' || part === '.')) return '';
  return filesDir.replace(/\/$/, '') + '/manga-translations';
}

// Document grants apply to the complete encoded URI, not its decoded path.
async function documentKey(uri: string): Promise<string> {
  const file = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
  try {
    const md = cryptoFramework.createMd('SHA256');
    const buffer = new ArrayBuffer(256 * 1024);
    while (true) {
      const n = await fileIo.read(file.fd, buffer);
      if (n === 0) break;
      await md.update({ data: new Uint8Array(buffer, 0, n) });
    }
    const bytes = (await md.digest()).data;
    let key = '';
    for (let i = 0; i < bytes.length; i++) key += bytes[i].toString(16).padStart(2, '0');
    return key;
  } finally {
    await fileIo.close(file);
  }
}

export async function mangaImageKey(uri: string): Promise<string> {
  if (!/^file:\/\/(?:docs)?\/[^/]/.test(uri) || uri.includes('\0') || uri.split('/').includes('..')) return '';
  try {
    const key = uri.startsWith('file:///') ?
      (await hash.hash(uri.substring(7), 'sha256')).toLowerCase() : await documentKey(uri);
    return IMAGE_KEY.test(key) ? key : '';
  } catch (_) {
    return '';
  }
}

// A page can contain multiple occurrences of each translated line. Keep only
// the normalized boxes and their translations, never image paths or OCR input.
function checkedRegions(rows: MangaRegion[]): MangaRegion[] {
  if (!Array.isArray(rows) || rows.length > MAX_REGIONS) return [];
  const result: MangaRegion[] = [];
  for (const row of rows) {
    if (!row || !Number.isFinite(row.x) || !Number.isFinite(row.y) ||
      !Number.isFinite(row.width) || !Number.isFinite(row.height) ||
      row.x < 0 || row.y < 0 || row.width <= 0 || row.height <= 0 ||
      row.x + row.width > 1 + Number.EPSILON || row.y + row.height > 1 + Number.EPSILON ||
      typeof row.text !== 'string' || row.text.length > MAX_TEXT_LENGTH || !row.text.trim() ||
      /[\u0000-\u0008\uFFFD]/.test(row.text)) return [];
    result.push({ x: row.x, y: row.y, width: row.width, height: row.height, text: row.text });
  }
  return result;
}

// A partial page can be displayed offline and retried on the next request.
export interface MangaCacheEntry {
  regions: MangaRegion[];
  partial: boolean;
}

export async function readMangaCache(filesDir: string, key: string): Promise<MangaCacheEntry> {
  const empty: MangaCacheEntry = { regions: [], partial: false };
  const root = mangaCacheRoot(filesDir);
  if (!root || !IMAGE_KEY.test(key)) return empty;
  try {
    if (!(await fileIo.lstat(root)).isDirectory()) return empty;
    const path = root + '/' + key + '.json';
    const stat = await fileIo.lstat(path);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_PAGE_BYTES) return empty;
    const text = await fileIo.readText(path, { length: stat.size });
    const data = JSON.parse(text) as MangaCacheEntry;
    if (data && typeof data.partial === 'boolean') return { regions: checkedRegions(data.regions), partial: data.partial };
    return empty;
  } catch (_) {
    return empty;
  }
}

export async function writeMangaCache(filesDir: string, key: string, regions: MangaRegion[],
  current: () => boolean, partial: boolean = false): Promise<boolean> {
  const root = mangaCacheRoot(filesDir);
  if (!root || !IMAGE_KEY.test(key)) return false;
  let temp = '';
  try {
    if (!current()) return false;
    const rows = checkedRegions(regions);
    if (rows.length === 0) return false;
    const entry: MangaCacheEntry = { regions: rows, partial };
    const bytes = new util.TextEncoder().encodeInto(JSON.stringify(entry));
    if (bytes.byteLength > MAX_PAGE_BYTES) return false;
    try {
      await fileIo.mkdir(root);
    } catch (error) {
      if ((error as BusinessError).code !== 13900015 || !(await fileIo.lstat(root)).isDirectory()) return false;
    }
    temp = root + '/' + util.generateRandomUUID() + '.tmp';
    const file = await fileIo.open(temp, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    try {
      const written = await fileIo.write(file.fd, bytes.buffer as ArrayBuffer, { length: bytes.byteLength });
      if (written !== bytes.byteLength) return false;
    } finally {
      await fileIo.close(file);
    }
    // No yield between invalidation check and publication. A cache clear
    // during the asynchronous file write must not bring the result back.
    if (!current()) return false;
    fileIo.renameSync(temp, root + '/' + key + '.json');
    temp = '';
    return true;
  } catch (_) {
    return false;
  } finally {
    if (temp) {
      try { await fileIo.unlink(temp); } catch (_) {}
    }
  }
}

export async function removeMangaCache(filesDir: string, key: string): Promise<boolean> {
  const root = mangaCacheRoot(filesDir);
  if (!root || !IMAGE_KEY.test(key)) return false;
  try {
    if (!(await fileIo.lstat(root)).isDirectory()) return false;
    await fileIo.unlink(root + '/' + key + '.json');
    return true;
  } catch (error) {
    return (error as BusinessError).code === 13900002;
  }
}
