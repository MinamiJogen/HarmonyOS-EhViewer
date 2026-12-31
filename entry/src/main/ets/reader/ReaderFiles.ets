import { common } from '@kit.AbilityKit';
import { fileIo, fileUri, picker } from '@kit.CoreFileKit';
import { systemShare } from '@kit.ShareKit';
import { uniformTypeDescriptor } from '@kit.ArkData';
import { image } from '@kit.ImageKit';
import { photoAccessHelper } from '@kit.MediaLibraryKit';
import { readerImagePath, releaseReaderMap } from './ReaderArt';

export type ReaderFileAction = 'gallery' | 'file' | 'share';

async function readerFileExtension(path: string, checkFormat: boolean): Promise<string> {
  const ext = path.match(/\.(jpg|jpeg|png|gif|webp|bmp|avif|heic|heif)$/i);
  if (ext && !checkFormat) return ext[0];
  // A URL with no suffix is cached as .jpg even for GIF, PNG and WebP pages.
  const source = image.createImageSource(path);
  try {
    const mime = (await source.getImageInfo()).mimeType.toLowerCase();
    if (mime === 'image/jpeg') return '.jpg';
    if (/^image\/(png|gif|webp|bmp|avif|heic|heif)$/.test(mime)) return '.' + mime.substring(6);
    return ext ? ext[0] : '.img';
  } finally {
    await source.release();
  }
}

function readerExportUri(uri: string, path: string): string {
  return uri.startsWith('file://docs/') ? uri : fileUri.getUriFromPath(path);
}

async function copyReaderImage(path: string, destination: string, mode: number): Promise<boolean> {
  const target = await fileIo.open(destination, mode);
  try {
    await fileIo.copyFile(path, target.fd);
  } finally {
    await fileIo.close(target);
  }
  return true;
}

async function saveToGallery(context: common.UIAbilityContext, uri: string, path: string, title: string,
  extension: string): Promise<boolean> {
  if (extension === '.img') throw new Error('图库不支持此图片格式，请保存至文件');
  const config: photoAccessHelper.PhotoCreationConfig = {
    title: title,
    fileNameExtension: extension.substring(1).toLowerCase(),
    photoType: photoAccessHelper.PhotoType.IMAGE
  };
  const helper = photoAccessHelper.getPhotoAccessHelper(context);
  try {
    const targets = await helper.showAssetsCreationDialog([readerExportUri(uri, path)], [config]);
    if (targets.length === 0) return false;
    // Per-asset errors are returned in place of the URI.
    if (!targets[0].startsWith('file://')) throw new Error('图库无法保存此图片，请保存至文件');
    return await copyReaderImage(path, targets[0], fileIo.OpenMode.WRITE_ONLY);
  } finally {
    try { await helper.release(); } catch (_) {}
  }
}

export async function readerFileAction(context: common.UIAbilityContext, uri: string, page: number,
  action: ReaderFileAction): Promise<boolean> {
  const path = readerImagePath(uri);
  if (!path.startsWith('/') || !await fileIo.access(path)) throw new Error('请等待当前图片加载完成');
  if (action === 'share') {
    if (canIUse('SystemCapability.Collaboration.SystemShare')) {
      const record: systemShare.SharedRecord = {
        utd: uniformTypeDescriptor.UniformDataType.IMAGE,
        uri: readerExportUri(uri, path)
      };
      await new systemShare.ShareController(new systemShare.SharedData(record)).show(context, {});
      return true;
    }
    throw new Error('当前设备未提供系统分享，可选择保存至文件');
  }
  const title = '第' + (page + 1) + '页';
  const extension = await readerFileExtension(path, action === 'gallery');
  if (action === 'gallery') {
    return saveToGallery(context, uri, path, title, extension);
  }
  const selected = await new picker.DocumentViewPicker(context).save({ newFileNames: [title + extension] });
  if (selected.length < 1) return false;
  if (readerImagePath(selected[0]) === path) throw new Error('请选择不同的保存位置');
  return copyReaderImage(path, selected[0], fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
}

export async function writeReaderThumb(uri: string, destination: string): Promise<void> {
  if (!uri || !destination) return;
  const source = image.createImageSource(readerImagePath(uri));
  let bitmap: image.PixelMap | undefined = undefined;
  const packer = image.createImagePacker();
  try {
    const info = await source.getImageInfo();
    const size = info.size;
    const scale = Math.min(1, 244 / Math.max(1, size.width, size.height));
    bitmap = await source.createPixelMap({
      desiredSize: { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) }
    });
    const bytes = await packer.packToData(bitmap, { format: 'image/jpeg', quality: 84 });
    const file = await fileIo.open(destination, fileIo.OpenMode.CREATE | fileIo.OpenMode.WRITE_ONLY | fileIo.OpenMode.TRUNC);
    try {
      await fileIo.write(file.fd, bytes);
    } finally {
      await fileIo.close(file);
    }
  } finally {
    await releaseReaderMap(bitmap);
    await source.release();
    await packer.release();
  }
}
