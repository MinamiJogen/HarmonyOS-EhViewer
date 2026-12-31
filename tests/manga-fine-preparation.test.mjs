import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../entry/src/main/ets/reader/translation/' + name + '.ets', import.meta.url), 'utf8');
const core = ['FineAlignment', 'FineDuplicates', 'FineAnchors', 'MangaTypeset', 'FinePageCache', 'FineRead', 'FinePrepare']
  .map(read).join('\n').replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const overlay = read('MangaOverlay');
const methods = overlay.slice(overlay.indexOf('  aboutToAppear('), overlay.indexOf('  build()'));
const script = new vm.Script(stripTypeScriptTypes(`
  ${core}
  class Overlay {
    sequence = 0; timer = -1; mounted = false; canvasReady = true;
    getUIContext() { return { getHostContext: () => ({ filesDir: '/files' }) }; }
    ${methods}
  }
  ({ Overlay, prefetchFinePage, clearFinePages })
`));

const tick = () => new Promise(resolve => setImmediate(resolve));
const page = 'book/7/2';
const file = 'file:///files/page-2.jpg';
const regions = Object.freeze([Object.freeze({
  x: .1, y: .1, width: .22, height: .18, kind: 'dialogue', text: '消息'
})]);
const anchor = { x: .12, y: .12, width: .2, height: .17, text: '甲乙丙丁', vertical: false };
const visible = () => true;

// Execute the reader's overlay lifecycle, cache, preparation, anchor lookup,
// matching and typesetting. Only native OCR, decoding/repair and Canvas are
// simulated. The worker's adjusted box differs from both input boxes.
function setup(pageId = page) {
  const timers = new Map();
  const state = { ocr: [], decodes: [], workers: [], released: [], layers: [], closed: [], timers };
  let id = 0;
  const { Overlay, prefetchFinePage, clearFinePages } = script.runInNewContext({
    fineLayerPath:(dir,id,index)=>dir+'/'+id+'.layers/'+index+'.png',
    fileIo: {
      accessSync: () => false, OpenMode:{READ_ONLY:0,NOFOLLOW:1,NONBLOCK:2},
      open: async path=>{state.layers.push(path);return {fd:22};},
      close: async file=>state.closed.push(file.fd)
    },
    image: {createImageSource:()=>({
      getImageInfo:async()=>({size:{width:1200,height:1600}}),
      createPixelMap:async()=>{
        if(state.corrupt)throw Error('truncated');
        if(state.waitDecode)await state.waitDecode;
        return {id:88,getPixelBytesNumber:()=>7680000};
      },
      release:async()=>state.closed.push('source')
    })},
    mangaCacheRoot: () => '/files/cache',
    setTimeout: (fn, ms) => { timers.set(++id, {fn, ms}); return id; },
    clearTimeout: n => timers.delete(n),
    recognizeFineAnchors: async uri => {
      state.ocr.push(uri);
      if (state.blockOcr) await state.blockOcr;
      return [anchor];
    },
    loadMangaBackdrop: async (uri, input, active, tone, layout) => {
      state.decodes.push(uri);
      const {rows, anchors} = await layout(.75);
      if (!active()) return undefined;
      const bitmap = { id: state.workers.length + 1, getPixelBytesNumber: () => 8000000 };
      state.workers.push({uri, input, rows, anchors:[...anchors], tone:[...tone], bitmap});
      if (state.failWorker) return undefined;
      return {bitmap, styles:[6], positions:[.14,.15,.2,.16], vertical:[rows[0].vertical]};
    },
    releaseReaderMap: async bitmap => state.released.push(bitmap.id)
  });
  function mount() {
    const paints = [], text = [];
    const slot = Object.assign(new Overlay(), {
      finePage:pageId, sourceUri:file, regions, aspect:.75, language:'Japanese',
      viewBrightness:0, viewContrast:0, viewExposure:0, paints, text,
      canvas: {
        width:300, height:400, clearRect: () => { text.length = 0; },
        save() {}, beginPath() {}, rect() {}, clip() {}, restore() {}, strokeText() {},
        drawImage: bitmap => paints.push(bitmap.id), fillText: str => text.push(str)
      }
    });
    slot.aboutToAppear();
    return slot;
  }
  const fire = ms => {
    const entry = [...timers].find(([, t]) => t.ms === ms);
    assert.ok(entry, 'expected a ' + ms + 'ms timer');
    timers.delete(entry[0]);
    return entry[1].fn();
  };
  const warm = (live = visible) => prefetchFinePage(pageId, file, '/files', regions, 'Japanese', [0,0,0], live);
  return { state, mount, warm, fire, clear:clearFinePages };
}

const stored = '572c68ff-4daf-4e44-97b7-5eaf0b0d70ae';
test('a persisted page uses its physical index, skips OCR and never draws captions over the PNG',async()=>{
  const {state,warm,mount,fire,clear}=setup(stored+'/57/2');
  warm();
  await tick();
  const slot=mount();
  assert.deepEqual(state.layers,['/files/'+stored+'.layers/2.png']);
  assert.deepEqual(state.closed,['source',22]);
  assert.deepEqual(slot.paints,[88]);
  assert.deepEqual(slot.text,[]);
  assert.deepEqual(state.ocr,[]);
  assert.deepEqual(state.decodes,[]);
  assert.deepEqual(state.workers,[]);
  slot.crop={left:.1,top:.125,width:.5,height:.5};
  slot.viewContrast=10;
  let rect;
  slot.canvas.drawImage=(_bitmap,...args)=>{rect=args;};
  slot.draw();
  assert.deepEqual(rect,[-60,-100,600,800]);
  assert.match(slot.canvas.filter,/contrast/);
  assert.deepEqual(slot.text,[]);
  slot.aboutToDisappear();
  fire(200);
  clear();
  assert.deepEqual(state.released,[88]);
});

test('a missing or unreadable PNG falls back to the paid text without contacting the provider', async()=>{
  const {state,mount,fire}=setup(stored+'/4/2');
  state.corrupt=true;
  const slot=mount();
  await fire(0);
  assert.deepEqual(state.closed,['source',22]);
  assert.deepEqual(slot.paints,[1]);
  assert.deepEqual(slot.text,['消','息']);
});

test('leaving the page during PNG decoding releases the stale result without starting OCR', async()=>{
  const {state,mount,fire}=setup(stored+'/4/2');
  let resume;
  state.waitDecode=new Promise(resolve=>{resume=resolve;});
  const slot=mount();
  const pending=fire(0);
  await tick();
  slot.aboutToDisappear();
  resume();
  await pending;
  await tick();
  assert.deepEqual(state.closed,['source',22]);
  assert.deepEqual(state.released,[88]);
  assert.deepEqual(state.ocr,[]);
  assert.deepEqual(slot.paints,[]);
});

test('a finished preload draws on mount and survives remount without any new OCR or repair work', async () => {
  const { state, mount, warm, fire, clear } = setup();
  warm();
  await tick();
  assert.equal(state.workers.length,1);
  const work = state.workers[0];
  assert.equal(work.input,regions);
  assert.deepEqual(work.anchors,[.12,.12,.2,.17,4]);
  assert.equal(work.rows[0].text,'消息');
  assert.equal(work.rows[0].anchored,true);
  assert.equal(work.rows[0].vertical,true);
  assert.ok(Math.abs(work.rows[0].x - .116)<1e-8);
  const first = mount();
  assert.deepEqual(first.paints,[1]);
  assert.deepEqual(first.text,['消','息']);
  assert.equal(first.resolvedRegions(.75)[0].x,.14);
  assert.equal(state.timers.size,0);
  first.aboutToDisappear();
  fire(200);
  const second = mount();
  assert.deepEqual(second.paints,[1]);
  assert.equal(state.timers.size,0);
  assert.deepEqual(state.ocr,[file]);
  assert.deepEqual(state.decodes,[file]);
  assert.equal(state.workers.length,1);
  second.aboutToDisappear();
  clear();
  assert.deepEqual(state.released,[]);
  fire(200);
  assert.deepEqual(state.released,[1]);
});

test('a visible overlay joins a running prefetch and a second canvas pins the same layer', async () => {
  const { state, mount, warm, fire, clear } = setup();
  let ready, live = true;
  state.blockOcr = new Promise(resolve => { ready = resolve; });
  warm(() => live);
  await tick();
  assert.deepEqual(state.decodes,[file]);
  assert.deepEqual(state.ocr,[file]);
  assert.equal(state.workers.length,0);
  const first = mount();
  const joined = fire(0);
  live = false;
  assert.deepEqual(first.paints,[]);
  assert.deepEqual(first.text,[]);
  ready();
  await joined;
  assert.deepEqual(first.paints,[1]);
  const second = mount();
  assert.deepEqual(second.paints,[1]);
  assert.deepEqual(state.ocr,[file]);
  assert.equal(state.workers.length,1);
  clear();
  first.aboutToDisappear();
  fire(200);
  assert.deepEqual(state.released,[]);
  second.draw();
  assert.deepEqual(second.paints,[1,1]);
  second.aboutToDisappear();
  fire(200);
  assert.deepEqual(state.released,[1]);
});

test('language and tone redo the layout or pixel repair, changing page or URI also refreshes OCR', async () => {
  const { state, mount, fire, clear } = setup();
  const slot = mount();
  await fire(0);
  assert.equal(slot.resolvedRegions(.75)[0].vertical,true);
  slot.language = 'English';
  slot.changePage();
  await fire(0);
  assert.equal(slot.resolvedRegions(.75)[0].vertical,false);
  slot.viewBrightness = 4;
  slot.viewContrast = -5;
  slot.viewExposure = 6;
  slot.changePage();
  await fire(0);
  assert.deepEqual(state.workers[2].tone,[4,-5,6]);
  assert.deepEqual(state.ocr,[file]);
  slot.finePage = 'book/8/2';
  slot.changePage();
  await fire(0);
  slot.sourceUri = file + '.replacement';
  slot.changePage();
  await fire(0);
  assert.deepEqual(state.ocr,[file,file,file+'.replacement']);
  assert.deepEqual(slot.paints,[1,2,3,4,5]);
  assert.equal(state.workers.length,5);
  slot.aboutToDisappear();
  clear();
  assert.deepEqual(state.released,[]);
  for (let i=0; i<5; i++) fire(200);
  assert.deepEqual(state.released,[1,2,3,4,5]);
  assert.equal(state.timers.size,0);
});

test('same-geometry text and a crop reuse the layer but a changed text length recalculates fitting', async () => {
  const { state, mount, fire } = setup();
  const slot = mount();
  await fire(0);
  slot.crop = { left:.1, top:0, width:.8, height:1 };
  slot.aspect = .6;
  slot.draw();
  slot.regions = [{...regions[0],text:'早安'}];
  slot.changePage();
  assert.deepEqual(slot.text,['早','安']);
  assert.deepEqual(slot.paints,[1,1,1]);
  assert.equal(state.timers.size,0);
  slot.regions = [{...regions[0],text:'早上好'}];
  slot.changePage();
  await fire(0);
  assert.deepEqual(slot.text,['早','上','好']);
  assert.deepEqual(slot.paints,[1,1,1,2]);
  assert.deepEqual(state.ocr,[file]);
  assert.equal(state.workers.length,2);
});

test('an unsuccessful prefetch does not prevent a foreground retry or leak the previous page', async () => {
  const { state, mount, warm, fire } = setup();
  state.failWorker = true;
  warm();
  await tick();
  assert.equal(state.workers.length,1);
  state.failWorker = false;
  const slot = mount();
  assert.deepEqual(slot.paints,[]);
  await fire(0);
  assert.deepEqual(slot.paints,[2]);
  assert.equal(state.workers.length,2);
  assert.deepEqual(state.ocr,[file]);
});
