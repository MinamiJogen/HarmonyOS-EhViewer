import { fileIo } from '@kit.CoreFileKit';
import { READER_IMAGE_EXTENSIONS } from '../constants/AppConstants';

export interface GalleryDirectoryIdentity {
  gid: number;
  site: string;
  token: string;
  title: string;
}

interface GalleryDirectoryMarker {
  gid: number;
  site: string;
  token: string;
}

const GALLERY_DIRECTORY_IDENTITY_FILE: string = '.e-harmony-gallery.json';
const GALLERY_DIRECTORY_SEGMENT_MAX_BYTES: number = 180;

function utf8Length(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x80) {
      bytes++;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xD800 && code <= 0xDBFF && index + 1 < value.length &&
      value.charCodeAt(index + 1) >= 0xDC00 && value.charCodeAt(index + 1) <= 0xDFFF) {
      bytes += 4;
      index++;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

function truncateUtf8(value: string, limit: number): string {
  let bytes = 0;
  let result = '';
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    let character = value.charAt(index);
    if (code >= 0xD800 && code <= 0xDBFF && index + 1 < value.length &&
      value.charCodeAt(index + 1) >= 0xDC00 && value.charCodeAt(index + 1) <= 0xDFFF) {
      character += value.charAt(index + 1);
      index++;
    } else if (code >= 0xD800 && code <= 0xDFFF) {
      character = '_';
    }
    const length = utf8Length(character);
    if (bytes + length > limit) {
      break;
    }
    result += character;
    bytes += length;
  }
  return result;
}

export function galleryDirectorySegment(title: string, gid: number): string {
  const cleaned = title.replace(/[\/\\:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '');
  const result = truncateUtf8(cleaned, GALLERY_DIRECTORY_SEGMENT_MAX_BYTES).replace(/[.\s]+$/, '');
  return result.length > 0 ? result : `画廊 ${gid}`;
}

function normalizedDirectory(path: string): string {
  const value = path.trim().replace(/\/+$/, '') || (path.trim() === '/' ? '/' : '');
  if (!value.startsWith('/') || value.indexOf('\0') >= 0) {
    return '';
  }
  for (const segment of value.split('/')) {
    if (segment === '.' || segment === '..') {
      return '';
    }
  }
  return value;
}

function childDirectory(parent: string, segment: string): string {
  return parent === '/' ? `/${segment}` : `${parent}/${segment}`;
}

export async function downloadedCoverPath(directoryValue: string, afterPath: string = ''): Promise<string> {
  const directory = normalizedDirectory(directoryValue);
  if (directory.length === 0 || directory === '/') {
    return '';
  }
  try {
    const names = (await fileIo.listFile(directory)).filter((name: string): boolean => {
      const dot = name.lastIndexOf('.');
      const stem = name.substring(0, dot);
      return /^\d+$/.test(stem) && Number(stem) > 0 &&
        READER_IMAGE_EXTENSIONS.includes(name.substring(dot).toLowerCase());
    }).sort((left: string, right: string): number =>
      parseInt(left, 10) - parseInt(right, 10) || left.localeCompare(right));
    const start = afterPath ? names.indexOf(afterPath.substring(afterPath.lastIndexOf('/') + 1)) + 1 : 0;
    for (let index = start; index < names.length; index++) {
      const path = childDirectory(directory, names[index]);
      try {
        const stat = await fileIo.stat(path);
        if (stat.isFile() && stat.size > 0) {
          return path;
        }
      } catch (error) {
        // A page may have been removed since the listing.
      }
    }
  } catch (error) {
    // Imported records can outlive the directory they refer to.
  }
  return '';
}

export function isGalleryDirectory(path: string): boolean {
  const directory = normalizedDirectory(path);
  if (directory.length === 0) {
    return false;
  }
  try {
    return fileIo.accessSync(directory) && fileIo.statSync(directory).isDirectory();
  } catch (error) {
    return false;
  }
}

function matchingGalleryIdentity(directory: string, item: GalleryDirectoryIdentity): boolean {
  try {
    const identity = JSON.parse(fileIo.readTextSync(
      childDirectory(directory, GALLERY_DIRECTORY_IDENTITY_FILE))) as GalleryDirectoryMarker;
    return identity !== null && typeof identity.gid === 'number' && Number.isInteger(identity.gid) &&
      identity.gid === item.gid && typeof identity.site === 'string' && identity.site === item.site &&
      typeof identity.token === 'string' && identity.token === item.token;
  } catch (error) {
    return false;
  }
}

// Never remove a guessed directory or follow a symlink supplied by a restored record.
export function ownsGalleryDirectory(path: string, item: GalleryDirectoryIdentity): boolean {
  const directory = normalizedDirectory(path);
  if (!directory || directory === '/' || directory !== path) return false;
  try {
    const stat = fileIo.lstatSync(directory);
    const marker = fileIo.lstatSync(childDirectory(directory, GALLERY_DIRECTORY_IDENTITY_FILE));
    return stat.isDirectory() && !stat.isSymbolicLink() && marker.isFile() &&
      !marker.isSymbolicLink() && matchingGalleryIdentity(directory, item);
  } catch (error) {
    return false;
  }
}

function managedGalleryFile(name: string, total: number): boolean {
  if (['.ehviewer', '.e-harmony-book.json', '.e-harmony-pages.json'].includes(name)) return true;
  const receipt = name.match(/^\.(\d{8})\.original\.json(?:\.tmp)?$/);
  if (receipt) return Number(receipt[1]) > 0 && Number(receipt[1]) <= total;
  const file = name.match(/^(\d+)(\.[a-zA-Z0-9]+)(?:\.reuse)?(?:\.tmp)?$/);
  if (!file || !READER_IMAGE_EXTENSIONS.includes(file[2].toLowerCase())) return false;
  const page = Number(file[1]);
  const stem = page.toString();
  return page > 0 && page <= total && [stem, stem.padStart(5, '0'), stem.padStart(8, '0')].includes(file[1]);
}

export function removeManagedGalleryFiles(directory: string, item: GalleryDirectoryIdentity, total: number): boolean {
  if (!ownsGalleryDirectory(directory, item)) return false;
  try {
    for (const name of fileIo.listFileSync(directory)) {
      if (!managedGalleryFile(name, total)) continue;
      const path = childDirectory(directory, name);
      const stat = fileIo.lstatSync(path);
      if (stat.isFile() && !stat.isSymbolicLink()) fileIo.unlinkSync(path);
    }
    fileIo.unlinkSync(childDirectory(directory, GALLERY_DIRECTORY_IDENTITY_FILE));
    if (fileIo.listFileSync(directory).length === 0) fileIo.rmdirSync(directory);
    return true;
  } catch (error) {
    return false;
  }
}

interface StoredGalleryQuality {
  imageQuality?: string;
}

// A record-only removal may leave an older quality on disk. Resuming the
// opposite quality must allocate a different directory and keep the old one.
export function acceptsGalleryQuality(directory: string, quality: string): boolean {
  if (quality !== 'original' && quality !== 'compressed') return true;
  try {
    for (const name of ['.e-harmony-book.json', '.e-harmony-pages.json']) {
      const path = childDirectory(directory, name);
      if (!fileIo.accessSync(path)) continue;
      const stored = (JSON.parse(fileIo.readTextSync(path)) as StoredGalleryQuality).imageQuality;
      if (stored === 'compressed' || stored === 'original') return quality === stored;
    }
    if (quality === 'compressed') {
      return !fileIo.listFileSync(directory).some((name: string): boolean => /^\.\d{8}\.original\.json$/.test(name));
    }
    return true;
  } catch (error) {
    return false;
  }
}

function reservedDirectory(path: string, reservedPaths: string[]): boolean {
  return reservedPaths.some((reserved: string): boolean => normalizedDirectory(reserved) === path);
}

export function writeGalleryDirectoryIdentity(directoryValue: string, item: GalleryDirectoryIdentity): boolean {
  const directory = normalizedDirectory(directoryValue);
  if (!isGalleryDirectory(directory) || !Number.isInteger(item.gid) || item.gid <= 0 || item.site.length === 0) {
    return false;
  }
  const marker = childDirectory(directory, GALLERY_DIRECTORY_IDENTITY_FILE);
  const temporary = `${marker}.tmp`;
  let file: fileIo.File | undefined = undefined;
  let temporaryCreated = false;
  try {
    if (fileIo.accessSync(marker)) {
      return matchingGalleryIdentity(directory, item);
    }
    const identity: GalleryDirectoryMarker = { gid: item.gid, site: item.site, token: item.token };
    const text = JSON.stringify(identity);
    file = fileIo.openSync(temporary, fileIo.OpenMode.READ_WRITE | fileIo.OpenMode.CREATE | fileIo.OpenMode.TRUNC);
    temporaryCreated = true;
    const written = fileIo.writeSync(file.fd, text);
    fileIo.closeSync(file.fd);
    file = undefined;
    if (written !== utf8Length(text)) {
      return false;
    }
    // A failed write never leaves a partial identity file behind.
    if (fileIo.accessSync(marker)) {
      return matchingGalleryIdentity(directory, item);
    }
    fileIo.renameSync(temporary, marker);
    temporaryCreated = false;
    return matchingGalleryIdentity(directory, item);
  } catch (error) {
    return false;
  } finally {
    if (file) {
      try {
        fileIo.closeSync(file.fd);
      } catch (error) {
      }
    }
    if (temporaryCreated) {
      try {
        fileIo.unlinkSync(temporary);
      } catch (error) {
      }
    }
  }
}

export function chooseGalleryDirectory(
  parentValue: string,
  item: GalleryDirectoryIdentity,
  reservedPaths: string[],
  currentDirValue: string = ''
): string {
  const parent = normalizedDirectory(parentValue);
  const currentDir = normalizedDirectory(currentDirValue);
  if (!isGalleryDirectory(parent)) {
    return '';
  }
  const segment = galleryDirectorySegment(item.title, item.gid);
  const identitySuffix = ` [${item.site.replace(/[^A-Za-z0-9_-]/g, '_')}-${item.gid}]`;
  for (let index = 0; index < 10000; index++) {
    const suffix = index === 0 ? '' : `${identitySuffix}${index > 1 ? ` (${index})` : ''}`;
    const candidateSegment = truncateUtf8(segment,
      GALLERY_DIRECTORY_SEGMENT_MAX_BYTES - utf8Length(suffix)).replace(/[.\s]+$/, '') + suffix;
    const candidate = childDirectory(parent, candidateSegment);
    if (reservedDirectory(candidate, reservedPaths)) {
      continue;
    }
    try {
      const exists = fileIo.accessSync(candidate);
      if (!exists || (candidate === currentDir && fileIo.statSync(candidate).isDirectory())) {
        return candidate;
      }
    } catch (error) {
      // An inaccessible candidate must never be treated as a free destination.
      return '';
    }
  }
  return '';
}

export function findGalleryDirectory(
  parentValue: string,
  item: GalleryDirectoryIdentity,
  reservedPaths: string[] = [],
  imageQuality: string = ''
): string {
  const parent = normalizedDirectory(parentValue);
  if (!isGalleryDirectory(parent)) {
    return '';
  }
  try {
    for (const name of fileIo.listFileSync(parent)) {
      if (name.length === 0 || name === '.' || name === '..' || name.indexOf('/') >= 0 || name.indexOf('\0') >= 0) {
        continue;
      }
      const directory = childDirectory(parent, name);
      if (!reservedDirectory(directory, reservedPaths) && isGalleryDirectory(directory) &&
        matchingGalleryIdentity(directory, item) && acceptsGalleryQuality(directory, imageQuality)) {
        return directory;
      }
    }
  } catch (error) {
  }
  return '';
}

export function migrateGalleryDirectory(
  currentDirValue: string,
  item: GalleryDirectoryIdentity,
  reservedPaths: string[]
): string {
  const currentDir = normalizedDirectory(currentDirValue);
  if (currentDir.length === 0 || currentDir === '/' || !isGalleryDirectory(currentDir) ||
    reservedDirectory(currentDir, reservedPaths)) {
    return currentDirValue.trim();
  }
  const slash = currentDir.lastIndexOf('/');
  const parent = slash === 0 ? '/' : currentDir.substring(0, slash);
  const target = chooseGalleryDirectory(parent, item, reservedPaths, currentDir);
  if (target.length === 0 || !writeGalleryDirectoryIdentity(currentDir, item)) {
    return currentDir;
  }
  if (target === currentDir) {
    return currentDir;
  }
  try {
    if (fileIo.accessSync(target) || reservedDirectory(target, reservedPaths)) {
      return currentDir;
    }
    // Preserve image files and the recoverable identity in one directory rename.
    fileIo.renameSync(currentDir, target);
    return target;
  } catch (error) {
    return currentDir;
  }
}
