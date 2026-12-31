import { common } from '@kit.AbilityKit';
import { fileIo } from '@kit.CoreFileKit';
import { relationalStore } from '@kit.ArkData';
import { EhUrl, GallerySite } from '../ehviewer/EhNative';
import { BookmarkItem, QuickSearchItem } from '../models/AppModels';
import { HistoryItem, LocalGalleryRecord } from '../models/LocalModels';
import { DownloadBookTags, readBookTags } from '../download/DownloadLibrary';
import { ReaderLayout, ReaderNote, ReaderPreset } from '../reader/ReaderLayout';
import { parseBookmarks, parseQuickSearches, parseLocalGalleryRecord } from '../storage/PreferenceParsers';
import { readObjectString } from '../utils/RecordUtils';
import { copySelection, discardTemporaryDirectory } from './BookFiles';

export class LibraryBackup {
  format: string = 'E-Harmony/1';
  bookmarks: BookmarkItem[] = [];
  searches: QuickSearchItem[] = [];
  favorites: LocalGalleryRecord[] = [];
  history: HistoryItem[] = [];
  progress: Record<string, number> = {};
  notes: Record<string, ReaderNote[]> = {};
  downloads: LocalGalleryRecord[] = [];
  groups: Record<string, string> = {};
  tags: DownloadBookTags[] = [];
  presets: ReaderPreset[] = [];
  layouts: Record<string, ReaderLayout> = {};

  summary(): string {
    return `本地收藏 ${this.favorites.length} · 历史 ${this.history.length} · 书签 ${this.bookmarks.length}\n` +
      `快速搜索 ${this.searches.length} · 阅读进度 ${Object.keys(this.progress).length} · 批注书目 ${Object.keys(this.notes).length}\n` +
      `阅读预设 ${this.presets.length} · 标签书目 ${this.tags.length}\n下载任务 ${this.downloads.length}（保持暂停）`;
  }
}

function safeCover(url: string): string {
  return /^https:\/\/(?:[a-z0-9-]+\.)*(?:ehgt\.org|hath\.network|exhentai\.org|e-hentai\.org)\//i.test(url) ? url : '';
}

export function safeRecord(row: Record<string, Object>, allowLocal: boolean = false): LocalGalleryRecord | undefined {
  const value = parseLocalGalleryRecord(row);
  if (!value || !Number.isSafeInteger(value.gid) || (value.site !== GallerySite.E && value.site !== GallerySite.EX) ||
    (!/^[a-f0-9]{10}$/i.test(value.token) && !(allowLocal && value.token === 'offline'))) { return undefined; }
  value.detailUrl = value.token === 'offline' ? 'local://book/' + value.gid : EhUrl.galleryDetail(value.site, value.gid, value.token);
  value.cover = safeCover(value.cover);
  value.pages = Math.max(0, Math.min(100000, Math.floor(value.pages)));
  return value;
}

function historyRecord(value: LocalGalleryRecord, time: string): HistoryItem {
  return { gid: value.gid, token: value.token, title: value.title, titleJpn: value.titleJpn, cover: value.cover,
    detailUrl: value.detailUrl, site: value.site, uploader: value.uploader, categoryLabel: value.categoryLabel,
    posted: value.posted, pages: value.pages, language: value.language, rating: value.rating, visitedAt: time };
}

function checkedSetting(value: number, min: number, max: number, initial: number = 0): number {
  return Number.isInteger(value) && value >= min && value <= max ? value : initial;
}

function validatedLayout(value: ReaderLayout): ReaderLayout {
  const layout = new ReaderLayout();
  if (!value) { return layout; }
  layout.continuous = value.continuous === true;
  layout.dual = !layout.continuous && value.dual === true;
  layout.cover = value.cover === true;
  layout.offset = value.offset === true;
  layout.crop = value.crop === true;
  layout.hdr = value.hdr === true;
  layout.superResolution = value.superResolution === true;
  layout.brightness = checkedSetting(value.brightness, -60, 60);
  layout.contrast = checkedSetting(value.contrast, -80, 80);
  layout.sharpness = checkedSetting(value.sharpness, 0, 100);
  layout.exposure = checkedSetting(value.exposure, -200, 200);
  layout.tapMode = checkedSetting(value.tapMode, 0, 4);
  layout.doubleTap = checkedSetting(value.doubleTap, 0, 3);
  layout.tapSize = checkedSetting(value.tapSize, 10, 45, 30);
  layout.fixedScale = checkedSetting(value.fixedScale, 50, 300, 150);
  if (value.pagedDirection === '0' || value.pagedDirection === '1' || value.pagedDirection === '2') {
    layout.pagedDirection = value.pagedDirection;
  }
  if (value.pagedScaling && ['0', '1', '2', '3', '4'].includes(value.pagedScaling)) {
    layout.pagedScaling = value.pagedScaling;
  }
  if (value.pagedFixedScale !== undefined) layout.pagedFixedScale = checkedSetting(value.pagedFixedScale, 50, 300, 150);
  if (value.stripScale !== undefined) layout.stripScale = checkedSetting(value.stripScale, 100, 300, 100);
  if (['0', '1', '2'].includes(value.direction)) { layout.direction = value.direction; }
  if (['0', '1', '2', '3', '4'].includes(value.scaling)) { layout.scaling = value.scaling; }
  if (['0', '1', '2', '3'].includes(value.rotation)) { layout.rotation = value.rotation; }
  if (['0', '1', '2', '3', '4'].includes(value.start)) { layout.start = value.start; }
  return layout;
}

export function parseLibraryBackup(json: string): LibraryBackup {
  if (!json || json.length > 8388608) { throw new Error('备份为空或超过 8 MB'); }
  const raw = JSON.parse(json) as Record<string, Object>;
  const backup = new LibraryBackup();
  if (!raw || raw['format'] !== backup.format) { throw new Error('无法识别的备份格式'); }
  for (const key of ['history', 'favorites', 'downloads', 'bookmarks', 'searches']) {
    const rows = raw[key] as Record<string, Object>[];
    if (!Array.isArray(rows) || rows.length > 10000) { throw new Error('备份数据不完整或条目过多'); }
    if (key === 'bookmarks') {
      backup.bookmarks = parseBookmarks(JSON.stringify(rows)).filter((item: BookmarkItem): boolean =>
        /^https:\/\/(?:e-hentai\.org|exhentai\.org)\//i.test(item.url));
    } else if (key === 'searches') {
      backup.searches = parseQuickSearches(JSON.stringify(rows), 0).filter((item: QuickSearchItem): boolean =>
        item.site === GallerySite.E || item.site === GallerySite.EX);
    } else {
      for (const row of rows) {
        const value = safeRecord(row);
        if (!value) { continue; }
        if (key === 'history') { backup.history.push(historyRecord(value, readObjectString(row, 'visitedAt'))); }
        if (key === 'favorites') { backup.favorites.push(value); }
        if (key === 'downloads') { backup.downloads.push(value); }
      }
    }
  }
  const groups = raw['groups'] as Record<string, string>;
  for (const key of groups ? Object.keys(groups) : []) {
    if (/^ex?-\d{1,16}$/.test(key) && typeof groups[key] === 'string') {
      backup.groups[key] = groups[key].trim().slice(0, 80);
    }
  }
  if (Array.isArray(raw['tags'])) {
    backup.tags = readBookTags(JSON.stringify(raw['tags'])).filter((item: DownloadBookTags): boolean =>
      /^ex?-\d{1,16}$/.test(item.key));
  }
  const presets = raw['presets'] as ReaderPreset[];
  if (Array.isArray(presets)) {
    for (const preset of presets.slice(0, 100)) {
      if (!preset || typeof preset.name !== 'string' || !preset.name.trim()) { continue; }
      backup.presets.push({ name: preset.name.trim().slice(0, 80), layout: validatedLayout(preset.layout) });
    }
  }
  const layouts = raw['layouts'] as Record<string, ReaderLayout>;
  for (const key of layouts ? Object.keys(layouts) : []) {
    if (/^ex?-\d{1,16}$/.test(key)) { backup.layouts[key] = validatedLayout(layouts[key]); }
  }
  const pages = raw['progress'] as Record<string, number>;
  for (const key of pages ? Object.keys(pages) : []) {
    if (/^ex?-\d{1,16}$/.test(key) && Number.isInteger(pages[key]) && pages[key] > 0 && pages[key] <= 100000) {
      backup.progress[key] = pages[key];
    }
  }
  const notes = raw['notes'] as Record<string, ReaderNote[]>;
  for (const key of notes ? Object.keys(notes) : []) {
    if (!/^ex?-\d{1,16}$/.test(key) || !Array.isArray(notes[key])) { continue; }
    const valid: ReaderNote[] = [];
    for (const note of notes[key]) {
      if (!note || !Number.isInteger(note.page) || note.page < 0 || note.page > 100000 ||
        typeof note.text !== 'string' || note.text.length > 4096) { continue; }
      const item = new ReaderNote();
      item.page = note.page;
      item.text = note.text;
      item.bookmark = note.bookmark === true;
      item.favorite = note.favorite === true;
      valid.push(item);
    }
    if (valid.length) { backup.notes[key] = valid; }
  }
  return backup;
}

function field(rows: relationalStore.ResultSet, name: string): string {
  const index = rows.getColumnIndex(name);
  return index >= 0 && !rows.isColumnNull(index) ? rows.getString(index) : '';
}

function androidRow(rows: relationalStore.ResultSet, table: string, site: string, output: LibraryBackup): void {
  const timestamp = Number(field(rows, 'TIME'));
  const time = new Date(timestamp > 0 && timestamp < 8640000000000000 ? timestamp : Date.now()).toISOString();
  if (table === 'QUICK_SEARCH') {
    const query = field(rows, 'KEYWORD');
    if (!query) { return; }
    const flags = Number(field(rows, 'ADVANCE_SEARCH'));
    output.searches.push({ id: 'android-' + site + '-' + field(rows, '_id') + '-' + query, label: field(rows, 'NAME') || query,
      query, site, mode: 'normal', category: Number(field(rows, 'CATEGORY')), advancedEnabled: flags > 0,
      advancedFlags: Math.max(0, flags), minRating: field(rows, 'MIN_RATING'), pageFrom: field(rows, 'PAGE_FROM'),
      pageTo: field(rows, 'PAGE_TO'), savedAt: time });
    return;
  }
  const gid = Number(field(rows, 'GID'));
  const token = field(rows, 'TOKEN');
  if (!Number.isSafeInteger(gid) || gid <= 0 || !/^[a-f0-9]{10}$/i.test(token)) { return; }
  const record: LocalGalleryRecord = { gid, token, site, title: field(rows, 'TITLE'), titleJpn: field(rows, 'TITLE_JPN'),
    cover: safeCover(field(rows, 'THUMB')), detailUrl: EhUrl.galleryDetail(site, gid, token),
    categoryLabel: field(rows, 'CATEGORY'), posted: field(rows, 'POSTED'), uploader: field(rows, 'UPLOADER'),
    pages: Math.min(100000, Math.max(0, Number(field(rows, 'PAGES')) || 0)),
    language: field(rows, 'SIMPLE_LANGUAGE'), rating: Number(field(rows, 'RATING')) || 0 };
  if (table === 'HISTORY') { output.history.push(historyRecord(record, time)); }
  if (table === 'LOCAL_FAVORITES') { output.favorites.push(record); }
  if (table === 'DOWNLOADS') { output.downloads.push(record); }
  if (table === 'BOOKMARKS') {
    output.bookmarks.push({ title: record.title, url: record.detailUrl, categoryLabel: record.categoryLabel });
    const note = new ReaderNote();
    note.page = Math.max(0, Number(field(rows, 'PAGE')) || 0);
    note.bookmark = true;
    output.notes[site + '-' + gid] = [note];
  }
}

export async function readLibrarySelection(context: common.UIAbilityContext, uri: string, android: boolean,
  site: string): Promise<LibraryBackup> {
  const temp = await fileIo.mkdtemp(context.cacheDir + '/restore-XXXXXX');
  const name = 'backup.db';
  const path = temp + '/' + name;
  try {
    await copySelection(uri, path, android ? 128 * 1024 * 1024 : 8388608);
    if (!android) { return parseLibraryBackup(await fileIo.readText(path)); }
    const source = await relationalStore.getRdbStore(context, {
      name, rootDir: temp, isReadOnly: true, securityLevel: relationalStore.SecurityLevel.S1
    });
    try {
      const output = new LibraryBackup();
      let known = false;
      for (const table of ['LOCAL_FAVORITES', 'HISTORY', 'QUICK_SEARCH', 'BOOKMARKS', 'DOWNLOADS']) {
        const schema = await source.querySql("SELECT name FROM sqlite_master WHERE type='table' AND upper(name)=?", [table]);
        const exists = schema.rowCount > 0;
        schema.close();
        if (!exists) { continue; }
        known = true;
        const rows = await source.querySql('SELECT * FROM ' + table + ' LIMIT 10001');
        try {
          if (rows.rowCount > 10000) { throw new Error('单表超过 10000 条，无法完整合并'); }
          while (rows.goToNextRow()) { androidRow(rows, table, site, output); }
        } finally { rows.close(); }
      }
      if (!known) { throw new Error('没有找到支持的 EhViewer 数据表'); }
      return output;
    } finally { await source.close(); }
  } finally { await discardTemporaryDirectory(temp); }
}
