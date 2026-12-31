import { FineJob } from './FinePlan';

interface TextGallery {
  title: string;
  originalTitle: string;
  language: string;
  pages: number;
  tags: Record<string, string[]>;
}

function plainText(value: string): string {
  if (typeof value !== 'string') return '';
  return value.replace(/(?:https?:\/\/|file:\/\/|data:image\/)[^\s]+/gi, '〔链接〕');
}

// Rebuild the allowlisted background instead of serializing local records.
// Never serialize a gallery record, a page path, a source URL or other site data.
function textGallery(job: FineJob): TextGallery {
  let source: TextGallery;
  try {
    source = JSON.parse(job.background) as TextGallery;
  } catch (_) {
    throw new Error('精翻作品资料损坏，请重新创建任务');
  }
  const tags: Record<string, string[]> = {};
  for (const key of ['artist', 'group', 'parody', 'character']) {
    const values = source?.tags?.[key];
    if (Array.isArray(values)) tags[key] = values.slice(0, 24).map((value: string) => plainText(value).slice(0, 80));
  }
  return {
    title: plainText(source?.title ?? '').slice(0, 500),
    originalTitle: plainText(source?.originalTitle ?? '').slice(0, 500),
    language: plainText(source?.language ?? '').slice(0, 80), pages: job.record.pages, tags
  };
}

export function fineImageContext(job: FineJob, indices: number[]): string {
  const gallery = textGallery(job);
  return JSON.stringify({ gallery, indices });
}
