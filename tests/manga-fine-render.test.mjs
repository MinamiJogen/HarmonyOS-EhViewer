import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../entry/src/main/ets/reader/translation/' + name + '.ets',
  import.meta.url), 'utf8').replace(/^import .*;$/gm, '').replace(/^export /gm, '').replace(/^@Concurrent$/gm, '');
const code = ['FineDuplicates', 'MangaTypeset', 'FineRender'].map(source).join('\n');
const script = new vm.Script(stripTypeScriptTypes(code + '\n;renderFineLayer'));
const regions = [
  {x:.1, y:.1, width:.1, height:.1, text:'请喝吧……喝完就回去忙你的工作我也还有事……去不了', kind:'dialogue'},
  {x:.1, y:.2, width:.1, height:.1, text:'请吧……喝完就回去工作吧我还有事……走不了', kind:'dialogue'},
  {x:.1, y:.3, width:.1, height:.1, text:'次日', kind:'caption'}
];

function fixture(config = {}) {
  const log = [], canvases = [], fills = [], strokes = [];
  let active = true;
  function note(event) {
    log.push(event);
    if (event === config.stop) active = false;
    if (event === config.fail) throw new Error('/private/sdk-error');
  }
  const bitmap = {
    setTransferDetached(value) { assert.equal(value,false); note('shared'); },
    async release() { note('release patch'); }
  };
  const layer = {
    bitmap, width:1140, height:1521, vertical:[true,true,false], styles:[0,22,1],
    positions:[944/1140,119/1521,136/1140,159/1521,989/1140,18/1521,139/1140,85/1521,.1,.7,.3,.12],
    ...config.layer
  };
  const frame = {
    async getImageInfo() { note('info'); return {size:config.size ?? {width:1140,height:1521}}; },
    async readPixels({region, stride, pixels}) {
      note('pixels');
      const {x,y,size} = region;
      assert.ok(x>=0 && y>=0 && x+size.width<=1140 && y+size.height<=1521);
      assert.equal(stride,size.width*4);
      assert.equal(pixels.byteLength,stride*size.height);
      if (!config.blank) new Uint8Array(pixels).set([21,21,21,255]);
    },
    async release() { note('release frame'); }
  };
  const png = new Uint8Array([137,80,78,71,13,10,26,10]).buffer;
  const draw = script.runInNewContext({
    ArrayBuffer, LengthMetricsUnit:{PX:'px'},
    RenderingContextSettings:class { constructor(enabled){assert.ok(enabled);} },
    OffscreenCanvas:class {
      constructor(w,h,unit) {
        assert.deepEqual([w,h,unit],[1140,1521,'px']);
        note('canvas');
        this.width = w; this.height = h; canvases.push(this);
      }
      getContext(type) {
        assert.equal(type,'2d');
        return {
          drawImage(input,...args) {
            note('patch'); assert.equal(input,bitmap); assert.deepEqual(args,[0,0,1140,1521]);
          },
          fillText(text,x,y) {
            note('fill'); fills.push({text,x,y,color:this.fillStyle,font:this.font});
          },
          strokeText(text) {
            note('stroke'); strokes.push({text,color:this.strokeStyle,width:this.lineWidth});
          },
          getPixelMap(...args) {
            note('snapshot'); assert.deepEqual(args,[0,0,1140,1521]); return frame;
          }
        };
      }
    },
    taskpool:{
      Task:class {constructor(fn,...args) { this.run = () => fn(...args); }},
      Priority:{LOW:2},
      async execute(task,priority) {
        assert.equal(priority,2); note('worker'); return task.run();
      }
    },
    image:{
      createImagePacker() {
        note('packer');
        return {
          async packToData(input,opts) {
            note('pack');
            assert.equal(input,frame);
            assert.deepEqual(structuredClone(opts),{format:'image/png',quality:100});
            return config.empty ? new ArrayBuffer(0) : png;
          },
          async release() { note('release packer'); }
        };
      }
    },
    async prepareFinePage(page,uri,dir,rows,language,tone,needed) {
      assert.equal(page,'job/0'); assert.equal(uri,'file:///book/1.jpg');
      assert.equal(dir,'/private'); assert.equal(language,'Japanese');
      assert.ok(needed()); assert.deepEqual([...tone],[]); assert.equal(rows,regions);
      note('prepare'); return config.missing ? undefined : layer;
    }
  });
  return {log,canvases,fills,strokes,png,
    run:()=>draw('job/0','file:///book/1.jpg','/private',regions,'Japanese',()=>active)};
}

test('the complete layer combines the background repair with positioned, deduplicated vertical and horizontal glyphs',async()=>{
  const copy = structuredClone(regions);
  const {run,log,canvases,fills,strokes,png} = fixture();
  assert.equal(await run(),png);
  assert.deepEqual(regions,copy);
  assert.equal(fills.map(f=>f.text).join('').replaceAll('︙','…'),regions[1].text+regions[2].text);
  assert.ok(fills.slice(0,-1).every(f=>f.x>989 && f.y>=18 && f.y<104 && f.color==='#151515'));
  assert.ok(fills.every(f=>/^400 [0-9.]+px sans-serif$/.test(f.font)));
  assert.equal(fills.at(-1).color,'#FAFAFA');
  assert.equal(fills.at(-1).text,'次日');
  assert.equal(strokes.length,1);
  assert.equal(strokes[0].color,'#171717');
  assert.ok(strokes[0].width>0);
  assert.ok(log.indexOf('patch')<log.indexOf('stroke') && log.indexOf('stroke')<log.indexOf('fill'));
  assert.deepEqual(log.slice(-3),['release packer','release frame','release patch']);
  assert.ok(log.includes('worker'));
  assert.equal(canvases.length,1);
  assert.equal(canvases[0].width,1);
});

test('unrepairable artwork still receives a transparent text-only layer with outlines', async()=>{
  const {run,log,strokes,png} = fixture({layer:{bitmap:undefined,styles:[0,16,1]}});
  assert.equal(await run(),png);
  assert.ok(!log.includes('patch') && !log.includes('release patch'));
  assert.equal(strokes[0].color,'#FFFFFF');
  assert.equal(strokes.at(-1).color,'#171717');
});

test('a runtime without worker canvas support reuses the same patch, positions and job',async()=>{
  const {run,log,png} = fixture({fail:'worker'});
  assert.equal(await run(),png);
  for (const stage of ['prepare','worker','canvas','pack','release patch']) {
    assert.equal(log.filter(s=>s===stage).length,1);
  }
});

test('bad preparation, blank frames and failed encoding never produce a checkpoint',async()=>{
  for (const config of [{missing:true},{layer:{width:undefined}},{layer:{vertical:[]}},
    {layer:{positions:[]}},{layer:{bitmap:undefined}},{layer:{styles:[]}},
    {size:{width:1,height:1}},{blank:true},{empty:true},{fail:'snapshot'},{fail:'pack'}]) {
    const {run,log,canvases}=fixture(config);
    await assert.rejects(run(),/^Error: 嵌字图层生成失败/);
    const hasPatch = !config.missing && !Object.hasOwn(config.layer ?? {},'bitmap');
    assert.equal(log.filter(s=>s==='release patch').length,Number(hasPatch));
    for (const [start,end] of [['info','release frame'],['packer','release packer']]) {
      assert.equal(log.filter(s=>s===start).length,log.filter(s=>s===end).length);
    }
    assert.ok(canvases.every(canvas=>canvas.width===1 && canvas.height===1));
    if (config.blank || config.size) assert.ok(!log.includes('pack'));
  }
});

test('late results are discarded when paused during either preparation or rendering',async()=>{
  for (const stop of ['prepare','pack']) {
    const {run,log} = fixture({stop});
    await assert.rejects(run(),/已停止嵌字/);
    assert.equal(log.at(-1),'release patch');
    assert.equal(log.includes('worker'),stop==='pack');
  }
});
