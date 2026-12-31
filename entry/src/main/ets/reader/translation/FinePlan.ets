import { LocalGalleryRecord } from '../../models/LocalModels';
import { NativeGalleryDetail } from '../../ehviewer/EhNative';
import { MangaRegion } from './MangaRegions';
import { FineResult } from './FineApi';

// This receipt contains no bearer URL. Recreating a link on resume is
// idempotent for the same private Grok file.
export interface FineAsset {
  id: string;
  expiresAt: number;
}

export interface FineSheet {
  imageId: string;
  bytes: number;
  mtime: number;
  weight?: number;
  asset?: FineAsset;
  done: boolean;
  regions: MangaRegion[];
}

export interface FineBatch {
  indices: number[];
  requestId: string;
  session: string;
  unlisted?: boolean;
  uploadError?: string;
  tokens?: number;
  usd?: number;
}

// Only provider IDs survive a restart, never the JSONL or the embedded images.
export interface FineFileBatch {
  requestId: string;
  name: string;
  fileId: string;
  uploadedAt: number;
  creating: boolean;
}

export interface FineCloudProgress {
  checkedAt: number;
  total: number;
  pending: number;
  cancelled: number;
  success?: number;
  errors?: number;
}

// Keep only a small index in a job. Reading a gallery never loads its raw replies.
export interface FineReply {
  requestId: string;
  kind: string;
  created: number;
  length: number;
}

export interface FineJob {
  id: string;
  fingerprint: string;
  // Optional permission to read this already-submitted batch only.
  readFingerprint?: string;
  record: LocalGalleryRecord;
  created: number;
  state: string;
  phase: string;
  percent: number;
  error: string;
  background: string;
  base: string;
  origin: number;
  enabled: boolean;
  sheets: FineSheet[];
  pending: FineBatch[];
  route?: string;
  allowFiles?: boolean;
  groupLimit?: number;
  waitingWave?: boolean;
  onlyReuse?: boolean;
  replies?: FineReply[];
  provider: string;
  model: string;
  context?: number;
  batchId?: string;
  fileBatch?: FineFileBatch;
  cloud?: FineCloudProgress;
  lookupRetries?: number;
  expiresAt?: number;
  cancelRequested?: boolean;
  added?: number;
  tokens: number;
  usd: number;
  missingCost: boolean;
  reused: number;
  // Cloud receipts and durable, reader-ready pages are separate milestones.
  completed: number;
  lettered?: number;
  submitted: number;
}

// Detail pages use display names (sometimes with a TR suffix), saved galleries can use short codes.
export function fineLanguageWarning(language: string): string {
  const value = language.trim().toLowerCase();
  if (/^(?:zh|zho|chi|chs|cht|cn)(?:$|[-_\s])/.test(value) ||
    /\bchinese(?:tr)?\b|中文|汉语|漢語|简体|簡體|繁体|繁體/.test(value)) {
    return '该画廊已经是中文，是否还要精翻？';
  }
  if (!value || /^(?:unknown|n\/a|none|und|translated|textless|[-–—?]+)(?:$|\s)|未知|无文字/.test(value)) {
    return '请注意该画廊是否有可翻译内容。';
  }
  return '';
}

export function fineRecord(detail: NativeGalleryDetail, site: string): LocalGalleryRecord {
  return {
    gid: detail.gid, token: detail.token, title: detail.title, titleJpn: detail.titleJpn,
    cover: detail.cover, detailUrl: detail.detailUrl, site, uploader: detail.uploader,
    categoryLabel: detail.categoryLabel, posted: detail.posted, pages: detail.pages,
    language: detail.language, rating: detail.rating
  };
}

// Do not send the detail object. It includes credentials, comments and the uploader,
// who need not be the author. Only share the fields listed in the consent prompt.
export function fineBackground(detail: NativeGalleryDetail): string {
  const tags: Record<string, string[]> = {};
  for (const group of detail.tagGroups) {
    const key = group.name.toLowerCase().replace(/[:：]/g, '').trim();
    if (['artist', 'group', 'parody', 'character'].includes(key)) {
      tags[key] = group.tags.slice(0, 24).map((tag: string) => tag.slice(0, 80));
    }
  }
  return JSON.stringify({ title: detail.title.slice(0, 500), originalTitle: detail.titleJpn.slice(0, 500),
    language: detail.language.slice(0, 80), pages: detail.pages, tags });
}

export function finePlan(job: FineJob, ids: string[], base?: FineJob): void {
  const previous = new Map<string, FineSheet>();
  if (base && base.id === job.base && base.state === 'done' && base.record.site === job.record.site) {
    for (const sheet of base.sheets) {
      if (sheet.done && sheet.imageId) previous.set(sheet.imageId, sheet);
    }
  }
  const sheets: FineSheet[] = [];
  let reused = 0;
  for (let i = 0; i < job.record.pages; i++) {
    const imageId = ids[i] || '';
    const match = imageId ? previous.get(imageId) : undefined;
    if (match) reused++;
    const regions: MangaRegion[] = match ? match.regions : [];
    sheets.push({ imageId, bytes: 0, mtime: 0, done: !!match, regions });
  }
  job.sheets = sheets;
  job.reused = reused;
  job.completed = reused;
  job.lettered = 0;
}

export function fineUsage(job: FineJob, tokens: number, usd: number): void {
  job.tokens += tokens;
  if (usd < 0) job.missingCost = true;
  else job.usd = Math.round((Math.max(0, job.usd) + usd) * 1e10) / 1e10;
}

// Accept a subset only when every returned index is unique and in scope.
// Never pay to translate already verified pages again after a partial result.
export function fineReceive(job: FineJob, batch: FineBatch, result: FineResult): string {
  const expected = new Set<number>(batch.indices);
  const valid = result.state === 'done' && result.pages.length > 0 &&
    result.pages.every(page => expected.delete(page.index));
  fineUsage(job, result.tokens, result.usd);
  job.pending = job.pending.filter((row: FineBatch) => row.requestId !== batch.requestId);
  if (!valid) {
    job.submitted -= batch.indices.length;
    return result.error || '云端未完整返回本批页码和译文，请核对后重试';
  }
  for (const page of result.pages) {
    job.sheets[page.index].regions = page.regions;
    job.sheets[page.index].done = true;
    job.completed++;
  }
  if (expected.size) {
    job.submitted -= expected.size;
    return '有 ' + expected.size + ' 页未完成，已保留其余译文，重试仅提交未完成页';
  }
  return '';
}

export function fineNext(job: FineJob): number[] {
  const waiting = new Set<number>();
  for (const batch of job.pending) {
    for (const index of batch.indices) waiting.add(index);
  }
  const next: number[] = [];
  for (let i = 0; i < job.sheets.length; i++) {
    if (!job.sheets[i].done && !waiting.has(i)) next.push(i);
  }
  return next;
}

// Derive the hand-off from the saved receipts. A process killed immediately
// after fineReceive must resume locally even before the UI phase was saved.
export function fineLettering(job: FineJob): boolean {
  return job.state !== 'done' && job.state !== 'cancelled' && job.record.pages > 0 &&
    job.completed === job.record.pages && !job.pending.length;
}

export function fineCreating(job: FineJob): boolean {
  // Persisting a rejected turn reduces submitted before the worker marks
  // the job failed. That intermediate snapshot must not reopen the upload UI.
  return job.provider === 'grok-batch' && job.state === 'active' && !job.error && !job.waitingWave && !fineLettering(job) &&
    (job.submitted + job.reused < job.record.pages ||
    job.pending.some((batch: FineBatch) => !batch.session));
}
