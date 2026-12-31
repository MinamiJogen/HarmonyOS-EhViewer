import { mendLettering } from './MangaInk';
import { balloonRegions } from './FineBalloons';
import { placeFineBlocks } from './FinePlacement';
import { locateFineEffect } from './FineEffects';

// The worker receives normalized geometry only. Return one style word per
// region and an optional transparent, full-page RGBA layer in original space.
@Concurrent
export function restoreMangaPixels(buffer: ArrayBuffer, width: number, height: number,
  boxes: number[], tone: number[] = [], hints: number[] = [],
  targets: number[] = [], anchors: number[] = [], effects: boolean[] = []): ArrayBuffer {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
    width * height > 3500000 || buffer.byteLength !== width * height * 4 ||
    boxes.length > 1024 || boxes.length % 4 !== 0) throw new Error('嵌字区域无效');
  const count = boxes.length / 4;
  const fine = hints.length === count && count > 0;
  const header = fine ? count * 20 : count * 4;
  const pixels = new Uint8Array(buffer);
  const outlined = new Uint8Array(count);
  if (fine) {
    boxes = boxes.slice();
    hints = hints.slice();
    const paper = balloonRegions(pixels, width, height);
    placeFineBlocks(targets.length ? targets : boxes.slice(), boxes, hints, paper, anchors, width / height);
    let attempts = 0;
    for (let i = 0; i < count && attempts < 6; i++) {
      if (hints[i] > 0 || !effects[i]) continue;
      attempts++;
      const run = locateFineEffect(pixels, width, height, targets.length ? targets : boxes, 4 * i, paper);
      if (run.length !== 4) continue;
      for (let k = 0; k < 4; k++) boxes[4 * i + k] = run[k];
      paper.push(...run);
      hints[i] = 1;
      outlined[i] = 1;
    }
  }
  const result = new ArrayBuffer(header + buffer.byteLength);
  const styles = new Uint32Array(result, 0, count);
  if (fine) new Float32Array(result, count * 4, boxes.length).set(boxes);
  const patch = new Uint8Array(result, header);
  const slope = 1 + (tone[1] ?? 0) / 100;
  const gain = Math.pow(2, (tone[2] ?? 0) / 100) * slope;
  const bias = (tone[0] ?? 0) * 1.5 + (1 - slope) * 127.5;
  // Bound pathological receipts containing many repeated, page-sized boxes.
  let budget = Math.min(3500000, width * height * 2);
  let painted = false;
  for (let i = 0; i < count; i++) {
    // An unverified model box could be on the face of a character. Keep
    // that drawing intact and let the reader use a thin outline instead.
    if (fine && hints[i] < 0) continue;
    // A confirmed position (16) is independent of the ink/patch bits.
    // Even textured paper that cannot be repaired may have a reliable box.
    if (fine && hints[i] > 0) styles[i] |= 16;
    const x = boxes[4 * i];
    const y = boxes[4 * i + 1];
    const w = boxes[4 * i + 2];
    const h = boxes[4 * i + 3];
    if (!(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 1.000001 && y + h <= 1.000001)) continue;
    const left = Math.floor(x * width);
    const top = Math.floor(y * height);
    const right = Math.min(width, Math.ceil((x + w) * width));
    const bottom = Math.min(height, Math.ceil((y + h) * height));
    const area = (right - left) * (bottom - top);
    if (area > budget || area > 600000 || Math.min(right - left, bottom - top) < 5) continue;
    budget -= area;
    styles[i] |= mendLettering(pixels, patch, width, height, left, top, right, bottom, gain, bias,
      fine && hints[i] > 0, !!outlined[i]);
    if (outlined[i]) styles[i] |= 8;
    if ((styles[i] & 4) !== 0) painted = true;
  }
  return painted ? result : result.slice(0, header);
}
