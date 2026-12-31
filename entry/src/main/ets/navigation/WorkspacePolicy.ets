// Only carry an online gallery's canonical locator and its one-based page.
// Do not serialize the navigation stack, credentials, images or local paths.
export const CONTINUATION_KEY: string = 'ehReadingV1';
export const LAUNCH_EVENT_KEY: string = 'ehLaunchEvent';
export const WORKSPACE_ENABLED_KEY: string = 'workspace_split';
export const FOLD_COLUMNS_KEY: string = 'workspace_fold_columns';
export const WINDOW_READER_KEY: string = 'reader_separate_window';
export const HANDOFF_KEY: string = 'reader_continuation_enabled';
export const SPLIT_RATIO_KEY: string = 'workspace_split_ratio';
export const PREVIEW_RATIO_KEY: string = 'workspace_preview_ratio';
export const GRIP_WIDTH: number = 20;

export interface ReadingPosition {
  url: string;
  page: number;
}

export interface WorkspaceWidths {
  columns: number;
  list: number;
  detail: number;
  previews: number;
}

export function workspaceWidths(width: number, listRatio: number, previewRatio: number,
  movingPreview: boolean = false, foldColumns: number = 0): WorkspaceWidths {
  const w = Number.isFinite(width) ? Math.max(1, Math.floor(width)) : 1;
  if (w < (foldColumns >= 2 ? 600 : 660) || foldColumns === 1) {
    return { columns: 1, list: 0, detail: w, previews: 0 };
  }
  // A full tri-fold display may report fewer vp than a wide tablet. Still
  // respect the actual window size when the app is tiled or floating.
  const triple = foldColumns === 3 ? w >= 736 : foldColumns === 0 && w >= 960;
  const compactTriple = triple && w < 880;
  const space = w - GRIP_WIDTH * (triple ? 2 : 1);
  const minList = compactTriple ? 164 : w < 660 ? 184 : 216;
  const minPreviews = triple ? (compactTriple ? 180 : 220) : 0;
  const available = space - (compactTriple || w < 660 ? 336 : 376);
  let list = Math.round(space * (Number.isFinite(listRatio) ? listRatio : 0.32));
  let previews = triple ? Math.round(space * (Number.isFinite(previewRatio) ? previewRatio : 0.25)) : 0;
  list = Math.max(minList, Math.min(available - minPreviews, list));
  previews = triple ? Math.max(minPreviews, Math.min(available - minList, previews)) : 0;
  if (movingPreview) {
    previews = Math.min(previews, available - list);
  } else {
    list = Math.min(list, available - previews);
  }
  return { columns: triple ? 3 : 2, list, detail: space - list - previews, previews };
}

export function validShortcut(value: string): boolean {
  return value === 'search' || value === 'history' || value === 'favorites' || value === 'downloads';
}

export function sharedGalleryUrl(value: string): string {
  const match = /(?:^|[\s<（(「【“"'])https?:\/\/(e-hentai\.org|exhentai\.org)\/g\/([1-9]\d{0,12})\/([a-f0-9]{10})(?=$|[/?#\s>,.。；，）)」】”"'])/i
    .exec(value.slice(0, 16384));
  if (!match) {
    return '';
  }
  return 'https://' + match[1].toLowerCase() + '/g/' + match[2] + '/' + match[3].toLowerCase() + '/';
}

export function decodePosition(value: string): ReadingPosition | undefined {
  if (value.length > 256 || value.length === 0) {
    return undefined;
  }
  try {
    const target = JSON.parse(value) as ReadingPosition;
    if (!target || typeof target.url !== 'string' || target.url.length === 0 ||
      sharedGalleryUrl(target.url) !== target.url || !Number.isInteger(target.page) ||
      target.page < 1 || target.page > 100000) {
      return undefined;
    }
    return { url: target.url, page: target.page };
  } catch (error) {
    return undefined;
  }
}

export function importKind(uri: string, type: string): string {
  if (uri.length > 8192 || !/^file:\/\/[^/\s]+\/[^\u0000\r\n]+$/i.test(uri)) {
    return '';
  }
  let file = uri.split(/[?#]/)[0];
  try {
    file = decodeURIComponent(file);
  } catch (error) {
    return '';
  }
  if (/\.(zip|cbz)$/i.test(file) || type === 'general.zip-archive') {
    return 'archive';
  }
  if (/\.(jpe?g|png|gif|webp|heic|heif|bmp|avif)$/i.test(file) ||
    /^general\.(image|jpeg|png|gif|webp|heic|heif|bmp|avif)(-image)?$/.test(type)) {
    return 'image';
  }
  return '';
}
