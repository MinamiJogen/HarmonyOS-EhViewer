import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../entry/src/main/ets/reader/translation/FineBalloons.ets',
  import.meta.url), 'utf8').replace(/^export /gm,'');
const find = vm.runInNewContext(stripTypeScriptTypes(source + '\n;balloonRegions'), { Math });

function fixture(scale = 1) {
  const width = 570 * scale, height = 760 * scale;
  const pixels = new Uint8Array(width * height * 4);
  function paint(x,y,w,h,shade) {
    for (let j = y*scale; j < (y+h)*scale; j++) for (let i = x*scale; i < (x+w)*scale; i++) {
      const p = 4*(j*width+i);
      pixels[p] = pixels[p+1] = pixels[p+2] = shade;
      pixels[p+3] = 255;
    }
  }
  paint(0,0,570,760,130);
  function lettering(cx,cy,cols,rows,shade = 20) {
    for (let col = 0; col < cols; col++) for (let row = 0; row < rows; row++) {
      const x = cx + 14*col - 7*(cols-1);
      const y = cy + 12*row - 6*(rows-1);
      paint(x-4,y-4,2,9,shade);
      paint(x+3,y-4,2,9,shade);
      paint(x-4,y-2,9,1,shade);
      paint(x-4,y+2,9,1,shade);
    }
  }
  function centers() {
    const boxes = find(pixels,width,height);
    const result = [];
    for(let i = 0; i < boxes.length; i += 4) {
      const [x,y,w,h] = boxes.slice(i,i+4);
      assert.ok(x >= 0 && y >= 0 && w > 0 && h > 0 && x+w <= 1 && y+h <= 1);
      result.push([Math.floor((x+w/2)*570),Math.floor((y+h/2)*760)]);
    }
    return result.sort((a,b)=>a[1]-b[1]);
  }
  return { paint, lettering, centers };
}

test('staggered joined narration panels have distinct lettering bounds at both sampling scales', () => {
  for (const scale of [1,2]) {
    const {paint,lettering,centers} = fixture(scale);
    // Two overlaps of different height and direction. The first has faint ink.
    paint(372,41,110,131,250);
    paint(479,5,86,122,250);
    lettering(426,106,5,8);
    lettering(522,66,4,7,195);
    paint(360,525,85,147,255);
    paint(442,649,100,94,255);
    lettering(402,598,4,8);
    lettering(492,696,5,5);
    assert.deepEqual(centers(), [[522,66],[426,106],[402,598],[492,696]]);
  }
});

test('ordinary two-column dialogue, offset tails and blank panels do not split or add boxes', () => {
  const {paint,lettering,centers} = fixture();
  paint(60,60,90,110,245);
  paint(46,116,20,5,245);
  lettering(105,115,2,6);
  paint(200,50,90,110,255);
  paint(288,90,100,125,255);
  lettering(245,105,3,6);
  assert.deepEqual(centers(),[[245,105],[105,115]]);
});

test('grey balloons and bright panels stay separate from similarly bright surrounding art', () => {
  const {paint,lettering,centers} = fixture(2);
  paint(0,0,570,760,203);
  paint(40,100,88,130,225);
  lettering(84,165,4,6);
  paint(40,327,88,130,158);
  lettering(84,392,4,6);
  paint(228,400,45,120,255);
  paint(242,420,2,80,20);
  paint(256,420,2,80,20);
  assert.deepEqual(centers(),[[84,165],[84,392]]);
});

test('invalid, oversized or truncated buffers never expose candidate geometry', () => {
  for (const [w,h] of [[0,10],[-1,5],[NaN,40],[10000,10000],[40,50]]) {
    assert.equal(find(new Uint8Array(4),w,h).length,0);
  }
});
