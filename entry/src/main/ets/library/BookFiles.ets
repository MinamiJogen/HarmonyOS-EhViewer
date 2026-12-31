import { taskpool } from '@kit.ArkTS';
import { common } from '@kit.AbilityKit';
import { fileIo, picker, fileUri } from '@kit.CoreFileKit';
import { image } from '@kit.ImageKit';
import { zlib } from '@kit.BasicServicesKit';
import { READER_IMAGE_EXTENSIONS } from '../constants/AppConstants';
import { checkBookZip, naturalPageOrder } from './ArchiveGuard';

export async function readableBookImage(path: string): Promise<boolean> {
  try {
    const source = image.createImageSource(path);
    try {
      const info = await source.getImageInfo();
      return info.size.width > 0 && info.size.height > 0;
    } finally { await source.release(); }
  } catch (error) { return false; }
}

export async function searchJpeg(uri: string, path: string): Promise<void> {
  const input = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
  try {
    const source = image.createImageSource(input.fd);
    try {
      const info = await source.getImageInfo();
      const factor = Math.min(1, 1600 / Math.max(info.size.width, info.size.height));
      const pixel = await source.createPixelMap({ desiredSize: {
        width: Math.max(1, Math.round(info.size.width * factor)),
        height: Math.max(1, Math.round(info.size.height * factor))
      } });
      const packer = image.createImagePacker();
      try {
        const bytes = await packer.packToData(pixel, { format: 'image/jpeg', quality: 88 });
        await writeBytes(path, bytes);
      } finally {
        await pixel.release();
        await packer.release();
      }
    } finally { await source.release(); }
  } finally { await fileIo.close(input); }
}

export async function writeBytes(path: string, bytes: ArrayBuffer): Promise<void> {
  const file = await fileIo.open(path, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
  try {
    if (await fileIo.write(file.fd, bytes) !== bytes.byteLength) { throw new Error('写入不完整，请检查剩余空间'); }
  } finally { await fileIo.close(file); }
}

export async function copySelection(uri: string, path: string, limit: number): Promise<void> {
  const input = await fileIo.open(uri, fileIo.OpenMode.READ_ONLY);
  try {
    const size = (await fileIo.stat(input.fd)).size;
    if (size <= 0 || size > limit) { throw new Error('文件为空或超出大小限制'); }
    await fileIo.copyFile(input.fd, path);
  } finally { await fileIo.close(input); }
}

export async function chooseDocument(context: common.UIAbilityContext, folder: boolean = false): Promise<string> {
  const options = new picker.DocumentSelectOptions();
  options.selectMode = folder ? picker.DocumentSelectMode.FOLDER : picker.DocumentSelectMode.FILE;
  options.maxSelectNumber = 1;
  const result = await new picker.DocumentViewPicker(context).select(options);
  return result[0] || '';
}

export async function saveDocument(context: common.UIAbilityContext, name: string, source: string): Promise<boolean> {
  const options = new picker.DocumentSaveOptions();
  options.newFileNames = [name];
  const result = await new picker.DocumentViewPicker(context).save(options);
  if (!result.length) { return false; }
  const target = await fileIo.open(result[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
  try { await fileIo.copyFile(source, target.fd); }
  finally { await fileIo.close(target); }
  return true;
}

@Concurrent
function validateZip(path: string): boolean {
  const input = fileIo.openSync(path);
  try {
    const length = fileIo.statSync(input.fd).size;
    checkBookZip(length, (offset: number, size: number): DataView => {
      if (offset < 0 || offset + size > length) { throw new Error('压缩包数据越界'); }
      const bytes = new ArrayBuffer(size);
      fileIo.lseek(input.fd, offset);
      if (fileIo.readSync(input.fd, bytes) !== size) { throw new Error('压缩包被截断'); }
      return new DataView(bytes);
    });
    return true;
  } finally { fileIo.closeSync(input); }
}

async function listImages(root: string, result: string[], depth: number): Promise<void> {
  if (depth > 12) { throw new Error('目录嵌套层数过多'); }
  for (const name of await fileIo.listFile(root)) {
    if (name.startsWith('.') || name === '__MACOSX') { continue; }
    const path = root + '/' + name;
    const stat = await fileIo.lstat(path);
    if (stat.isDirectory()) {
      await listImages(path, result, depth + 1);
    } else if (stat.isFile() && stat.size > 0 && READER_IMAGE_EXTENSIONS.includes(name.slice(name.lastIndexOf('.')).toLowerCase())) {
      if (result.length >= 6000) { throw new Error('单本最多导入 6000 张图片'); }
      result.push(path);
    }
  }
}

export async function importPages(uri: string, folder: boolean, temp: string, destination: string,
  progress: (text: string) => void): Promise<string[]> {
  let root = new fileUri.FileUri(uri).path;
  if (!folder) {
    const zip = temp + '/input.zip';
    await copySelection(uri, zip, 1536 * 1024 * 1024);
    await taskpool.execute(new taskpool.Task(validateZip, zip));
    progress('正在解压…');
    root = temp + '/unpacked';
    await fileIo.mkdir(root);
    await zlib.decompressFile(zip, root);
  }
  progress('正在整理图片…');
  const paths: string[] = [];
  await listImages(root, paths, 0);
  paths.sort(naturalPageOrder);
  if (!paths.length) { throw new Error('未找到支持的图片'); }
  const pages: string[] = [];
  for (let i = 0; i < paths.length; i++) {
    progress(`正在导入 · ${i + 1} / ${paths.length}`);
    const path = paths[i];
    const ext = path.slice(path.lastIndexOf('.')).toLowerCase();
    const out = destination + '/' + String(i + 1).padStart(8, '0') + ext;
    await fileIo.copyFile(path, out);
    if (!await readableBookImage(out)) { throw new Error('无法读取图片 ' + path.split('/').pop()); }
    pages.push(out);
  }
  return pages;
}

export async function exportPages(context: common.UIAbilityContext, name: string, files: string[]): Promise<boolean> {
  if (!files.length || files.includes('')) { throw new Error('请先修复缺页，再导出完整画廊'); }
  const temp = await fileIo.mkdtemp(context.cacheDir + '/book-export-XXXXXX');
  try {
    const dir = temp + '/pages';
    await fileIo.mkdir(dir);
    for (let i = 0; i < files.length; i++) {
      const ext = files[i].slice(files[i].lastIndexOf('.'));
      await fileIo.copyFile(files[i], dir + '/' + String(i + 1).padStart(8, '0') + ext);
    }
    const zip = temp + '/book.zip';
    await zlib.compressFile(dir, zip, {});
    return await saveDocument(context, name + '.cbz', zip);
  } finally { await discardTemporaryDirectory(temp); }
}

export async function discardTemporaryDirectory(path: string): Promise<void> {
  try { await fileIo.rmdir(path); } catch (error) {}
}
