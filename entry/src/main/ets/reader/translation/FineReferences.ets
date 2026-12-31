import { FineJob } from './FinePlan';
import { FineHost, finePaths } from './FineSource';
import { fineThumbnail } from './FineThumbnails';
import { FineReference } from './FineApi';

// Keep full resolution for all target pages. Fill the remaining request space
// with nearby references, closest first, then put them back into reading order.
export async function fineReferences(job: FineJob, host: FineHost, indices: number[],
  imageChars: number, active: () => boolean): Promise<FineReference[]> {
  const rows: FineReference[] = [];
  const start = indices[0];
  const end = indices[indices.length - 1];
  let room = 24750000 - imageChars;
  for (const index of [start - 1, end + 1, start - 2, end + 2]) {
    if (index < 0 || index >= job.record.pages || room <= 0) continue;
    if (!active()) return [];
    const paths = await finePaths(job, host, [index]);
    if (!active()) return [];
    const thumb = await fineThumbnail(paths[0], index);
    if (thumb.url.length > room) continue;
    room -= thumb.url.length;
    rows.push({ index, url: thumb.url });
  }
  if (rows.length) await finePaths(job, host, rows.map((ref: FineReference) => ref.index));
  return rows.sort((a: FineReference, b: FineReference) => a.index - b.index);
}
