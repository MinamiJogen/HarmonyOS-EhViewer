import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = ['MangaInk', 'MangaInpaint'].map(name =>
  readFileSync(new URL('../entry/src/main/ets/reader/translation/' + name + '.ets', import.meta.url), 'utf8'))
  .join('\n').replace(/^import .*;$/gm, '').replace(/^export /gm, '').replace(/^@Concurrent$/gm, '');
const restore = vm.runInNewContext(stripTypeScriptTypes(source + '\n;restoreMangaPixels'));
const W = 128, H = 80, rect = [.25, .25, .5, .5];
const at = (x, y) => 4 * (y * W + x);
const color = (raw, x, y) => Array.from(raw.slice(at(x, y), at(x, y) + 4));
const paper = (x, y) => [137 + x, 150 + y, 225, 255];
const dark = (x, y) => [12 + y, 14 + y, 18 + x, 255];
const white = [255,255,255,255], black = [12,12,12,255];
const letter = (x, y) => (x >= 60 && x <= 63 && y >= 26 && y <= 53) ||
  (x >= 51 && x <= 73 && y >= 32 && y <= 35);

function page(fn, boxes = rect) {
  const pixels = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) pixels.set(fn(x, y), at(x, y));
  const before = pixels.slice();
  const result = restore(pixels.buffer, W, H, boxes);
  assert.deepEqual(pixels, before);
  return { styles: [...new Uint32Array(result, 0, boxes.length / 4)], patch: new Uint8Array(result, boxes.length) };
}

test('thin letter shapes restore the original gradient, in both polarities, without modifying any clean pixel', () => {
  for (const bg of [paper, dark]) {
    const { styles, patch } = page((x,y) => letter(x,y) ? (bg === paper ? black : white) : bg(x,y));
    assert.deepEqual(styles, [bg === paper ? 6 : 7]);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        if (letter(x,y)) assert.deepEqual(color(patch,x,y), bg(x,y));
        else assert.equal(patch[at(x,y)+3], 0, x + ',' + y);
      }
    }
  }
});

test('a panel line crossing the OCR rectangle is protected on both sides of a nearby glyph', () => {
  const { patch } = page((x,y) => y === 22 || letter(x,y) ? black : white);
  assert.deepEqual(color(patch,61,30),white);
  for (let x = 0; x < W; x++) assert.deepEqual(color(patch,x,22),[0,0,0,0]);
});

test('repeated dark halftone dots survive even when the OCR box covers many of them', () => {
  const dot = (x,y) => x % 7 < 2 && y % 7 < 2;
  const plain = page((x,y) => dot(x,y) ? black : white);
  assert.equal(plain.patch.length,0);
  const { patch } = page((x,y) => letter(x,y) || (x < 46 && dot(x,y)) ? black : white);
  assert.deepEqual(color(patch,62,30),white);
  assert.deepEqual(color(patch,35,35),[0,0,0,0]);
});

test('a long vertical or horizontal ellipsis in a balloon is not a sheet of halftone dots', () => {
  const pink = [249,175,163,255];
  for (const vertical of [true,false]) {
    const ellipsis = (x,y) => {
      const along = vertical ? y - 22 : x - 46;
      const across = vertical ? x - 61 : y - 39;
      return along >= 0 && along < 36 && along % 4 < 2 && across >= 0 && across < 2;
    };
    const {patch, styles} = page((x,y) => ellipsis(x,y) ? black : pink);
    assert.deepEqual(styles, [6]);
    for (let y = 20; y < 60; y++) for (let x = 32; x < 96; x++) {
      if (ellipsis(x,y)) assert.deepEqual(color(patch,x,y),pink);
      else assert.equal(patch[at(x,y)+3],0);
    }
  }
});

test('a narrow crop of a dot screen stays intact when neighbouring rows are visible in the padding', () => {
  const dot = (x,y) => x % 6 < 2 && (y - 2) % 6 < 2 && y >= 2;
  const {patch} = page((x,y) => dot(x,y) ? black : white, [.25,.475,.5,.075]);
  assert.equal(patch.length,0);
});

test('a dotted rule continuing across the OCR boundary stays visible', () => {
  const rule = (x,y) => x % 5 < 2 && y >= 22 && y <= 23;
  const {patch} = page((x,y) => rule(x,y) || letter(x,y) ? black : white);
  assert.deepEqual(color(patch,61,30),white);
  for (let x = 32; x < 96; x++) assert.equal(patch[at(x,22)+3],0);
});

test('inconclusive boxes keep the original photo or drawing and request outlined type', () => {
  for (const fn of [
    (x,y) => (x + y) % 2 ? white : black,
    (x,y) => [x*2, y*3, x, 255],
    () => [230,220,206,0],
    () => [24,50,40,255]
  ]) {
    const { styles, patch } = page(fn);
    assert.equal(styles[0] & 2, 0);
    assert.equal(patch.length, 0);
  }
});

test('a low contrast antialias fringe follows its stroke without touching distant highlights', () => {
  const { patch } = page((x,y) => letter(x,y) ? black :
    x === 64 || x === 80 ? [240,240,240,255] : white);
  assert.deepEqual(color(patch,64,28),white);
  assert.deepEqual(color(patch,80,28),[0,0,0,0]);
});

test('two-pixel JPEG halos and narrow letter counters are cleaned on pink and dark paper', () => {
  for (const [bg,ink,sign] of [[[246,172,164,255],black,-1], [[21,32,38,255],white,1]]) {
    const shade = v => [...bg.slice(0,3).map(c => c + sign*v),255];
    const {patch, styles} = page((x,y) => {
      if (y === 22) return ink;
      if (y < 26 || y > 54) return bg;
      if (x === 64) return shade(23);
      if (x >= 61 && x <= 67) return ink;
      if (x === 68) return shade(34);
      if (x === 69 || x === 88) return shade(12);
      return bg;
    });
    assert.deepEqual(styles,[sign < 0 ? 6 : 7]);
    for (let x = 61; x <= 69; x++) assert.deepEqual(color(patch,x,40),bg);
    assert.equal(patch[at(88,40)+3],0);
    assert.equal(patch[at(65,22)+3],0);
  }
});

test('a change of hue beside an antialiased stroke is not treated as a second JPEG halo', () => {
  const pink = [246,172,164,255];
  const {patch} = page((x,y) => {
    if (letter(x,y)) return black;
    if (x === 64) return [210,136,128,255];
    if (x === 65) return [210,155,226,255];
    return pink;
  });
  assert.equal(patch[at(64,28)+3],255);
  assert.equal(patch[at(65,28)+3],0);
});

test('invalid bounds, malformed buffers and duplicate rectangles have bounded work', () => {
  assert.throws(() => restore(new ArrayBuffer(4), W, H, rect));
  assert.throws(() => restore(new ArrayBuffer(4), 1, 1, [1]));
  assert.throws(() => restore(new ArrayBuffer(4), 1, 1, Array(1028).fill(0)));
  const bounds = [NaN,0,.2,.2, -.1,.4,.3,.3, .9,.9,.2,.2];
  const { styles, patch } = page((x,y) => letter(x,y) ? black : white, bounds.concat(Array(100).fill(rect).flat()));
  assert.deepEqual(styles.slice(0,4), [0,0,0,6]);
  assert.equal(styles.at(-1),0);
  assert.equal(patch.length,W*H*4);
});
