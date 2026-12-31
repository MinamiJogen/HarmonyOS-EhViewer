import { DownloadQueueItem } from './DownloadModels';

// The same image can move to another page in a revision. Match by image key,
// never by page number or by equal file size.
export interface GalleryPageIndex {
  gid: number;
  site: string;
  token: string;
  imageQuality: string;
  ids: string[];
}

export function galleryImageId(url: string, gid: number, position: number): string {
  const match = /^(?:(?:https?:)?\/\/(?:e-hentai\.org|exhentai\.org))?\/s\/([0-9a-f]{10,40})\/([1-9]\d*)-([1-9]\d*)\/?(?:[?#].*)?$/i.exec(url);
  return match && Number(match[2]) === gid && Number(match[3]) === position + 1 ? match[1].toLowerCase() : '';
}

export function indexedGalleryPages(item: DownloadQueueItem, urls: string[]): GalleryPageIndex {
  const ids: string[] = [];
  for (let i = 0; i < urls.length; i++) {
    ids.push(galleryImageId(urls[i], item.gid, i));
  }
  return { gid: item.gid, site: item.site, token: item.token, imageQuality: item.imageQuality, ids };
}

export function readGalleryPageIndex(text: string, source: DownloadQueueItem): GalleryPageIndex | undefined {
  try {
    const parsed = JSON.parse(text) as GalleryPageIndex;
    if (parsed && parsed.gid === source.gid && parsed.site === source.site && parsed.token === source.token &&
      parsed.imageQuality === source.imageQuality && Array.isArray(parsed.ids) &&
      parsed.ids.length <= Math.max(source.pages, source.total) &&
      parsed.ids.every((id: string): boolean => typeof id === 'string' && (id === '' || /^[0-9a-f]{10,40}$/.test(id)))) {
      return parsed;
    }
  } catch (error) {
    return undefined;
  }
  return undefined;
}

export function reusablePageIndices(source: GalleryPageIndex, target: GalleryPageIndex): number[] {
  const map = new Map<string, number>();
  if ((source.imageQuality === 'original' || source.imageQuality === 'compressed') &&
    source.imageQuality === target.imageQuality && source.site === target.site &&
    source.gid < target.gid && source.token !== 'offline' && target.token !== 'offline') {
    for (let i = 0; i < source.ids.length; i++) {
      const id = source.ids[i];
      if (id && !map.has(id)) map.set(id, i);
    }
  }
  return target.ids.map((id: string): number => map.get(id) ?? -1);
}
