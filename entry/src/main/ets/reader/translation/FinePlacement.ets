// Match an entire page at once. A displaced sentence may be almost equally
// close to two adjacent balloons, while the next sentence only fits one of
// them. Each row gets a private fallback slot so missing text never forces
// a bad assignment. Costs are squared distances in page-width units.
const NO_MATCH: number = 10;

function assign(cost: Float64Array[], columns: number): Int32Array {
  const n = cost.length;
  const u = new Float64Array(n + 1);
  const v = new Float64Array(columns + 1);
  const owner = new Int32Array(columns + 1);
  const via = new Int32Array(columns + 1);
  const distance = new Float64Array(columns + 1);
  const busy = new Uint8Array(columns + 1);
  for (let row = 1; row <= n; row++) {
    owner[0] = row;
    let start = 0;
    distance.fill(Number.MAX_VALUE);
    busy.fill(0);
    do {
      busy[start] = 1;
      const i = owner[start];
      let delta = Number.MAX_VALUE;
      let end = 0;
      for (let j = 1; j <= columns; j++) {
        if (busy[j]) continue;
        const d = cost[i - 1][j - 1] - u[i] - v[j];
        if (d < distance[j]) {
          distance[j] = d;
          via[j] = start;
        }
        if (distance[j] < delta) {
          delta = distance[j];
          end = j;
        }
      }
      for (let j = 0; j <= columns; j++) {
        if (busy[j]) {
          u[owner[j]] += delta;
          v[j] -= delta;
        } else distance[j] -= delta;
      }
      start = end;
    } while (owner[start]);
    do {
      const previous = via[start];
      owner[start] = owner[previous];
      start = previous;
    } while (start);
  }
  const result = new Int32Array(n).fill(-1);
  for (let j = 1; j <= columns; j++) {
    if (owner[j]) result[owner[j] - 1] = j - 1;
  }
  return result;
}

function centre(boxes: number[], p: number): number {
  return boxes[p] + boxes[p + 2] * 0.5;
}

function inside(x: number, y: number, boxes: number[], p: number): boolean {
  return x >= boxes[p] && x <= boxes[p] + boxes[p + 2] && y >= boxes[p + 1] && y <= boxes[p + 1] + boxes[p + 3];
}

function lettering(paper: number[], anchors: number[]): Int32Array {
  const counts = new Int32Array(paper.length / 4);
  for (let i = 0; i < anchors.length; i += 5) {
    const x = centre(anchors, i);
    const y = centre(anchors, i + 1);
    for (let j = 0; j < paper.length; j += 4) {
      if (!inside(x, y, paper, j)) continue;
      // A single OCR region spanning both steps of a caption is not
      // evidence that its full character count belongs to just one side.
      if (anchors[i + 2] <= 1.22 * paper[j + 2] && anchors[i + 3] <= 1.22 * paper[j + 3]) {
        counts[j / 4] += anchors[i + 4];
      }
      break;
    }
  }
  return counts;
}

function costFor(target: number[], aligned: number[], i: number, hint: number, paper: number[],
  j: number, glyphs: number, aspect: number): number {
  if (!hint) return NO_MATCH;
  const dx = Math.abs(centre(target, i) - centre(paper, j));
  const dy = Math.abs(centre(target, i + 1) - centre(paper, j + 1));
  const area = paper[j + 2] * paper[j + 3] / (target[i + 2] * target[i + 3]);
  const length = Math.abs(hint);
  if (area < (length >= 7 ? 0.13 : 0.055) || area > 7 || dx > 0.26 || dy > 0.165) return NO_MATCH;
  const d = dx * dx + dy * dy / (aspect * aspect);
  if (d > (length >= 6 ? 0.071 : 0.022)) return NO_MATCH;
  const locked = hint > 0 && inside(centre(aligned, i), centre(aligned, i + 1), paper, j) &&
    aligned[i + 2] <= 1.25 * paper[j + 2] && aligned[i + 3] <= 1.25 * paper[j + 3];
  const lengthRatio = (length + 2) / (glyphs + 2);
  const mismatch = glyphs >= 3 ? Math.min(0.015, Math.abs(Math.log(lengthRatio)) * 0.008) : 0.003;
  return d + Math.abs(Math.log(area)) * 0.004 + mismatch - (locked ? 0.012 : 0);
}

// A nearly tied alternative must stay uncommitted. Check a free alternative
// and all pairwise swaps, not just the distance to the next closest bubble.
function clearChoice(i: number, chosen: Int32Array, cost: Float64Array[], used: Int32Array): boolean {
  const j = chosen[i];
  if (j < 0 || j >= used.length) return false;
  const margin = 0.0025;
  if (cost[i][j] + margin > cost[i][used.length + i]) return false;
  for (let other = 0; other < used.length; other++) {
    if (other === j) continue;
    const k = used[other];
    const alt = cost[i][other] - cost[i][j] + (k < 0 ? 0 : cost[k][j] - cost[k][other]);
    if (alt < margin) return false;
  }
  for (let k = 0; k < chosen.length; k++) {
    if (chosen[k] < used.length) continue;
    if (cost[k][j] - cost[k][chosen[k]] + cost[i][used.length + i] - cost[i][j] < margin) return false;
  }
  return true;
}

export function placeFineBlocks(target: number[], boxes: number[], hints: number[], paper: number[],
  anchors: number[], aspect: number): void {
  const n = hints.length;
  const m = paper.length / 4;
  if (!n || target.length !== n * 4 || boxes.length !== target.length || !(aspect > 0) ||
    !Number.isInteger(m) || m > 384 || n > 256) return;
  const counts = lettering(paper, anchors);
  const cost: Float64Array[] = [];
  for (let i = 0; i < n; i++) {
    const row = new Float64Array(m + n).fill(NO_MATCH);
    row[m + i] = Math.abs(hints[i]) >= 6 ? 0.071 : 0.026;
    for (let j = 0; j < m; j++) {
      row[j] = costFor(target, boxes, i * 4, hints[i], paper, j * 4, counts[j], aspect);
    }
    cost.push(row);
  }
  const chosen = assign(cost, m + n);
  const used = new Int32Array(m).fill(-1);
  for (let i = 0; i < n; i++) {
    if (chosen[i] < m) used[chosen[i]] = i;
  }
  for (let i = 0; i < n; i++) {
    const p = 4 * i;
    if (clearChoice(i, chosen, cost, used)) {
      for (let k = 0; k < 4; k++) boxes[p + k] = paper[4 * chosen[i] + k];
      hints[i] = Math.abs(hints[i]);
    } else if (hints[i] > 0) {
      // Don't let an oversized merged OCR region erase another caption
      // that has already claimed a separate part of that paper.
      for (let j = 0; j < m; j++) {
        if (used[j] < 0 || used[j] === i ||
          !inside(centre(paper, 4 * j), centre(paper, 4 * j + 1), boxes, p)) continue;
        for (let k = 0; k < 4; k++) boxes[p + k] = target[p + k];
        hints[i] = -hints[i];
        break;
      }
    }
  }
}
