import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const code = ['FinePlacement','FineEffects','FineBalloons','MangaInk','MangaInpaint'].map(name =>
  readFileSync(new URL('../entry/src/main/ets/reader/translation/'+name+'.ets', import.meta.url),'utf8'))
  .join('\n').replace(/^import .*;$/gm,'').replace(/^export /gm,'').replace(/^@Concurrent$/gm,'');
const {placeFineBlocks, locateFineEffect, restoreMangaPixels} = vm.runInNewContext(
  stripTypeScriptTypes(code+'\n;({placeFineBlocks,locateFineEffect,restoreMangaPixels})'),{ Math, ArrayBuffer });
const W=1140, H=1521;
const rect=([cx,cy,w,h])=>[(cx-w/2)/W,(cy-h/2-460)/H,w/W,h/H];
const col=(a,i)=>a.slice(i*4,i*4+4);
const cxy=(a,i)=>[Math.round(W*(a[4*i]+a[4*i+2]/2)),Math.round(460+H*(a[4*i+1]+a[4*i+3]/2))];

test('global placement keeps a vertical stack ordered and assigns both sides of stepped captions independently',()=>{
  const models=[[938,606,130,219],[750,843,211,187],[339,819,127,222],[384,1059,103,221],[128,1350,132,242],
    [351,1471,105,164],[798,1186,76,87],[998,1653,159,244],[800,1845,128,147]];
  const targets=models.flatMap(rect);
  const regions=[[851,673,210,258],[1031,595,138,230],[350,681,140,226],[359,946,142,208],[144,1236,156,246],
    [354,1475,104,156],[800,1848,136,154],[987,1653,162,264]];
  const expected=[[1031,595],[851,673],[350,681],[359,946],[144,1236],[354,1475],[798,1186],[987,1653],[800,1848]];
  for(const paper of [regions,regions.slice().reverse()]) {
    const placed=targets.slice();
    // Simulate a merged OCR caption, and a mistaken closest OCR match on the next line.
    placed.splice(0,4,...rect([937,635,365,275]));
    placed.splice(8,4,...rect(regions[3]));
    const hints=[15,-25,21,-16,-25,13,-4,34,19];
    const ocr=[...rect([937,635,365,275]),37,...rect(regions[3]),18];
    placeFineBlocks(targets,placed,hints,paper.flatMap(rect),ocr,W/H);
    assert.deepEqual(hints.map((_,i)=>cxy(placed,i)),expected);
    assert.deepEqual(hints,[15,25,21,16,25,13,-4,34,19]);
    assert.deepEqual(targets,models.flatMap(rect));
  }
});

test('corrected small and remote balloons from the earlier colour page keep their centres',()=>{
  const targets=[[222,654,78,122],[895,640,165,260],[679,1104,150,300],[962,1076,218,247],[260,1354,98,182]].flatMap(rect);
  const placed=targets.slice(), hints=[-2,-14,-20,-21,15];
  const paper=[[843,597,93,148],[159,603,28,72],[1052,698,37,98],[1061,1046,151,193],
    [441,1079,116,164],[274,1360,96,219]].flatMap(rect);
  placeFineBlocks(targets,placed,hints,paper,[],W/H);
  assert.deepEqual(hints.map((_,i)=>cxy(placed,i)),[[159,603],[843,597],[441,1079],[1061,1046],[274,1360]]);
});

test('a missing balloon is not forced onto a peer, an ambiguous pair stays put and titles remain unchanged',()=>{
  const targets=[[260,900,120,160],[260,900,120,160],[800,1230,100,154],[260,1350,110,180]].flatMap(rect);
  const paper=[[234,900,120,160],[286,900,120,160],[281,1373,100,182]].flatMap(rect);
  const placed=targets.slice(),hints=[-9,-9,-17,0];
  placeFineBlocks(targets,placed,hints,paper,[],W/H);
  for(let i=0;i<4;i++)assert.deepEqual(col(placed,i),col(targets,i));
  assert.deepEqual(hints,[-9,-9,-17,0]);
});

test('a horizontal keylined effect is recovered only over grey art, avoiding normal lettering and occupied balloons',()=>{
  const input=new Uint8Array(W*H*4);
  const target=rect([797,1186,76,87]);
  function paint(x,y,w,h,g){
    for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++) input.set([g,g,g,255],4*(j*W+i));
  }
  input.fill(158);
  for(let i=3;i<input.length;i+=4)input[i]=255;
  const draw=halo=>{
    for(let x=805;x<1025;x+=36){
      if (halo) {
        paint(x,668,31,9,250);
        paint(x+11,674,8,28,250);
        paint(x,686,31,9,250);
      }
      paint(x+2,670,27,5,20);
      paint(x+13,676,4,24,20);
      paint(x+2,688,27,5,20);
    }
  };
  draw(false);
  assert.equal(locateFineEffect(input,W,H,target,0,[]).length,0);
  draw(true);
  const detected=locateFineEffect(input,W,H,target,0,[]);
  assert.equal(detected.length,4);
  assert.equal(locateFineEffect(input,W,H,target,0,detected).length,0);
  const result=restoreMangaPixels(input.buffer,W,H,target,[],[-4],target,[],[true]);
  assert.ok(new Uint32Array(result,0,1)[0] & 8);
  assert.ok(new Float32Array(result,4,4)[2] > .17);
});
