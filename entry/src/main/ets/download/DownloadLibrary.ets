import {
  DownloadQueueItem, DOWNLOAD_STATUS_DONE, DOWNLOAD_STATUS_DELETED,
  DOWNLOAD_STATUS_PAUSED, DOWNLOAD_STATUS_FAILED, DOWNLOAD_STATUS_DOWNLOADING
} from './DownloadModels';

export const DOWNLOAD_SHELF_SORTS: string[] = [
  '最近添加', '最早添加', '标题 A–Z', '标题 Z–A', '上传者', '评分最高', '页数最多', '页数最少', '画廊编号降序', '最近更新'
];
export const DOWNLOAD_READ_FILTERS: string[] = ['全部进度', '未读', '阅读中', '已读'];
export const DOWNLOAD_QUEUE_FILTERS: string[] = ['全部状态', '等待', '下载中', '已暂停', '失败'];

export interface DownloadBookTags {
  key: string;
  tags: string[];
}

export interface DownloadListFilter {
  query: string;
  label: string;
  tag: string;
  status: number;
  sort: number;
  completed: boolean;
}

export type DownloadPageLookup = (item: DownloadQueueItem) => number;

export function bookKey(item: DownloadQueueItem): string {
  return item.site + '-' + item.gid.toString();
}

export function tagList(text: string): string[] {
  const result: string[] = [];
  for (const part of text.split(/[，,、\n]/)) {
    const tag = part.trim().slice(0, 40);
    if (tag && !result.includes(tag)) result.push(tag);
  }
  return result;
}

export function readBookTags(value: string): DownloadBookTags[] {
  try {
    const parsed = JSON.parse(value) as DownloadBookTags[];
    if (!Array.isArray(parsed)) return [];
    const entries: DownloadBookTags[] = [];
    for (const item of parsed) {
      if (!item || typeof item.key !== 'string' || !Array.isArray(item.tags)) continue;
      const tags = tagList(item.tags.filter((tag: string): boolean => typeof tag === 'string').join(','));
      if (tags.length) entries.push({ key: item.key, tags });
    }
    return entries;
  } catch (error) {
    return [];
  }
}

export function modifyBookTags(entries: DownloadBookTags[], keys: Set<string>, text: string,
  action: string): DownloadBookTags[] {
  const changes = tagList(text);
  const result = entries.filter((entry: DownloadBookTags): boolean => !keys.has(entry.key));
  const index = new Map<string, string[]>();
  for (const entry of entries) index.set(entry.key, entry.tags);
  for (const key of keys) {
    let tags = index.get(key) || [];
    if (action === 'add') {
      tags = tagList(tags.concat(changes).join(','));
    } else if (action === 'remove') {
      tags = tags.filter((value: string): boolean => !changes.includes(value));
    } else {
      tags = changes;
    }
    if (tags.length) result.push({ key, tags });
  }
  return result;
}

export function parseQueueOrder(raw: string): string[] {
  try {
    const keys = JSON.parse(raw) as string[];
    return Array.isArray(keys) ? keys.filter((key: string): boolean => typeof key === 'string') : [];
  } catch (error) {
    return [];
  }
}

// A running gallery stays pinned. Reordering the waiting jobs never starts a paused one.
export function downloadQueueKeys(items: DownloadQueueItem[], running: string, waiting: string[],
  saved: string[]): string[] {
  const candidates = new Set<string>();
  for (const item of items) {
    if (item.status !== DOWNLOAD_STATUS_DONE && item.status !== DOWNLOAD_STATUS_DELETED &&
      item.token !== 'offline') candidates.add(bookKey(item));
  }
  const result: string[] = [];
  for (const key of [running, ...waiting, ...saved]) {
    if (candidates.delete(key)) result.push(key);
  }
  for (const key of candidates) result.push(key);
  return result;
}

// A paused job can keep its user-selected position without joining the worker.
// Always show the running job first and runnable jobs in their actual dispatch order.
export function displayedDownloadOrder(items: DownloadQueueItem[], running: string, waiting: string[],
  saved: string[]): string[] {
  const visible = downloadQueueKeys(items, running, saved, waiting);
  if (!saved.length || !waiting.length) return visible;
  const candidates = new Set<string>(visible);
  candidates.delete(running);
  const sequence = waiting.filter((key: string): boolean => candidates.delete(key));
  const queued = new Set<string>(sequence);
  let index = 0;
  return visible.map((key: string): string => queued.has(key) ? sequence[index++] : key);
}

export function reorderDownloads(keys: string[], from: number, to: number): string[] {
  const result = keys.slice();
  if (from >= 0 && from < keys.length && to >= 0 && to < keys.length && from !== to) {
    const key = result.splice(from, 1)[0];
    result.splice(to, 0, key);
  }
  return result;
}

export function downloadReadingState(item: DownloadQueueItem, page: number): number {
  if (page <= 0) return 1;
  return page >= Math.max(item.total, item.pages, 1) ? 3 : 2;
}

function queueState(item: DownloadQueueItem): number {
  if (item.status === DOWNLOAD_STATUS_DOWNLOADING) return 2;
  if (item.status === DOWNLOAD_STATUS_PAUSED) return 3;
  if (item.status === DOWNLOAD_STATUS_FAILED) return 4;
  return 1;
}

function compareShelf(left: DownloadQueueItem, right: DownloadQueueItem, sort: number): number {
  switch (sort) {
    case 1: return left.createdAt.localeCompare(right.createdAt);
    case 2: return left.title.localeCompare(right.title);
    case 3: return right.title.localeCompare(left.title);
    case 4: return left.uploader.localeCompare(right.uploader);
    case 5: return right.rating - left.rating;
    case 6: return Math.max(right.pages, right.total) - Math.max(left.pages, left.total);
    case 7: return Math.max(left.pages, left.total) - Math.max(right.pages, right.total);
    case 8: return right.gid - left.gid;
    case 9: return right.updatedAt.localeCompare(left.updatedAt);
    default: return right.createdAt.localeCompare(left.createdAt);
  }
}

export function filterDownloads(items: DownloadQueueItem[], filter: DownloadListFilter,
  tags: Map<string, string[]>, readPage: DownloadPageLookup): DownloadQueueItem[] {
  const keywords = filter.query.trim().toLowerCase().split(/\s+/);
  const results: DownloadQueueItem[] = [];
  for (const item of items) {
    if (item.status === DOWNLOAD_STATUS_DELETED || (item.status === DOWNLOAD_STATUS_DONE) !== filter.completed ||
      (filter.label && item.label !== filter.label)) continue;
    if (filter.status > 0 &&
      (filter.completed ? downloadReadingState(item, readPage(item)) : queueState(item)) !== filter.status) continue;
    const custom = tags.get(bookKey(item)) || [];
    if (filter.tag && !custom.includes(filter.tag)) continue;
    if (keywords[0]) {
      const haystack = [item.title, item.titleJpn, item.gid.toString(), item.uploader, item.categoryLabel,
        item.language, item.label, ...custom].join(' ').toLowerCase();
      if (!keywords.every((word: string): boolean => haystack.includes(word))) continue;
    }
    results.push(item);
  }
  return results;
}

export function projectDownloads(items: DownloadQueueItem[], filter: DownloadListFilter, order: string[],
  tags: Map<string, string[]>, readPage: DownloadPageLookup): DownloadQueueItem[] {
  const results = filterDownloads(items, filter, tags, readPage);
  if (filter.completed) {
    results.sort((left: DownloadQueueItem, right: DownloadQueueItem): number => compareShelf(left, right, filter.sort));
  } else {
    const rank = new Map<string, number>();
    for (let i = 0; i < order.length; i++) rank.set(order[i], i);
    results.sort((left: DownloadQueueItem, right: DownloadQueueItem): number =>
      (rank.get(bookKey(left)) ?? order.length) - (rank.get(bookKey(right)) ?? order.length));
  }
  return results;
}
