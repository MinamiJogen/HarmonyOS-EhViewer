import { fileIo } from '@kit.CoreFileKit';
import { DownloadQueueItem, DownloadPageResult } from './DownloadModels';
import { GalleryDirectoryIdentity, ownsGalleryDirectory } from './GalleryDownloadDirectory';
import { verifiedOriginalDownloadPath, recordOriginalDownloadPage } from './OriginalDownloadPages';
import { GalleryPageIndex, readGalleryPageIndex } from './DownloadVersion';
import { READER_IMAGE_EXTENSIONS } from '../constants/AppConstants';

export const BOOK_SNAPSHOT_NAME: string = '.e-harmony-book.json';
export const PAGE_INDEX_NAME: string = '.e-harmony-pages.json';

function galleryIdentity(item: DownloadQueueItem): GalleryDirectoryIdentity {
  return { gid: item.gid, site: item.site, token: item.token, title: item.title };
}

export function existingGalleryIndex(item: DownloadQueueItem): GalleryPageIndex | undefined {
  try {
    if (!ownsGalleryDirectory(item.downloadDir, galleryIdentity(item))) return undefined;
    const path = item.downloadDir + '/' + PAGE_INDEX_NAME;
    if (!fileIo.lstatSync(path).isFile()) return undefined;
    return readGalleryPageIndex(fileIo.readTextSync(path), item);
  } catch (error) {
    return undefined;
  }
}

function receiptPath(directory: string, index: number): string {
  return directory + '/.' + (index + 1).toString().padStart(8, '0') + '.original.json';
}

// The worker calls this only for matching page keys and independently checks
// the result through its regular completed-page scan before skipping a request.
export async function copyMatchingDownload(source: DownloadQueueItem, from: number, path: string,
  target: DownloadQueueItem, to: number, active: () => boolean): Promise<boolean> {
  if (!active() || !path || source.site !== target.site || source.gid >= target.gid ||
    source.imageQuality !== target.imageQuality || source.token === 'offline' || target.token === 'offline' ||
    (source.imageQuality !== 'compressed' && source.imageQuality !== 'original') ||
    source.downloadDir === target.downloadDir || !ownsGalleryDirectory(source.downloadDir, galleryIdentity(source)) ||
    !ownsGalleryDirectory(target.downloadDir, galleryIdentity(target)) ||
    path.substring(0, path.lastIndexOf('/')) !== source.downloadDir) return false;
  const extension = path.substring(path.lastIndexOf('.')).toLowerCase();
  if (!READER_IMAGE_EXTENSIONS.includes(extension)) return false;
  const targetPath = target.downloadDir + '/' + (to + 1).toString().padStart(8, '0') + extension;
  const temp = targetPath + '.reuse.tmp';
  let cleanup = false;
  try {
    if (fileIo.accessSync(targetPath) || fileIo.accessSync(temp)) return false;
    const info = fileIo.lstatSync(path);
    if (!info.isFile() || info.size <= 0) return false;
    const receipt = receiptPath(source.downloadDir, from);
    const original = source.imageQuality === 'original';
    const result: DownloadPageResult = { path: targetPath, bytes: info.size, sourceUrl: '' };
    if (original) {
      if (!fileIo.lstatSync(receipt).isFile() ||
        verifiedOriginalDownloadPath(source.downloadDir, galleryIdentity(source), from) !== path) return false;
      result.sourceUrl = (JSON.parse(fileIo.readTextSync(receipt)) as DownloadPageResult).sourceUrl;
    } else if (fileIo.accessSync(receipt) || fileIo.accessSync(receiptPath(target.downloadDir, to))) {
      return false;
    }
    cleanup = true;
    await fileIo.copyFile(path, temp);
    if (!active() || fileIo.lstatSync(temp).size !== info.size || fileIo.accessSync(targetPath) ||
      !ownsGalleryDirectory(target.downloadDir, galleryIdentity(target))) return false;
    fileIo.renameSync(temp, targetPath);
    cleanup = false;
    if (original && !recordOriginalDownloadPage(target.downloadDir, galleryIdentity(target), to, result)) {
      fileIo.unlinkSync(targetPath);
      return false;
    }
    return true;
  } catch (error) {
    return false;
  } finally {
    if (cleanup) {
      try {
        fileIo.unlinkSync(temp);
      } catch (error) {
      }
    }
  }
}
