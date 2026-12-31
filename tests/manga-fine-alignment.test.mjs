import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../entry/src/main/ets/reader/translation/' + name + '.ets', import.meta.url), 'utf8');
const core = ['FineAlignment', 'FineDuplicates', 'MangaTypeset', 'FineAnchors', 'FinePageCache', 'FinePrepare'].map(read).join('\n')
  .replace(/^import .*;$/gm, '').replace(/^export /gm, '');
const overlay = read('MangaOverlay');
const methods = overlay.slice(overlay.indexOf('  aboutToAppear('), overlay.indexOf('  build()'));
const source = new vm.Script(stripTypeScriptTypes(`
  ${core}
  class Overlay {
    sequence = 0; timer = -1; mounted = false; canvasReady = true;
    getUIContext() { return { getHostContext: () => ({ filesDir: '/files' }) }; }
    ${methods}
  }
  ({ fineGeometry, alignFineRegions, distinctFineRegions, mangaLabels, fineAnchors, Overlay })
`));
const runtime = (bindings = {}) => source.runInNewContext({
  loadMangaBackdrop: async () => undefined,
  fileIo: { accessSync: () => false }, mangaCacheRoot: () => '/files/cache', ...bindings
});
const { fineGeometry, alignFineRegions, mangaLabels } = runtime();
const box = (x, y, width, height, text = '一二三四五六七', kind) => ({ x, y, width, height, text, kind });
const align = (rows, ocr = [], aspect = 1, lang = 'JAPANESE') =>
  alignFineRegions(rows, fineGeometry(ocr), aspect, lang);
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' != ' + b);

// Coordinates of the two readings near the cup on a 1140×1521 page.
const inBubble = box(989/1140,18/1521,139/1140,85/1521,'请吧……喝完就回去工作吧我还有事……走不了','dialogue');
const belowCup = box(944/1140,119/1521,136/1140,159/1521,'请喝吧……喝完就回去忙你的工作我也还有事……去不了','dialogue');

test('only the confirmed version of a displaced paraphrase reaches the canvas regardless of receipt order', () => {
  const { Overlay } = runtime();
  const later = box(.3,.7,.12,.09,'晚安','dialogue');
  for (const regions of [[belowCup,inBubble,later],[inBubble,belowCup,later]]) {
    const original = structuredClone(regions);
    const ink = [], outlines = [];
    const page = Object.assign(new Overlay(), {
      mounted:true, aspect:1140/1521, finePage:'1', regions,
      backdrop:{
        positions:regions.flatMap(r=>[r.x,r.y,r.width,r.height]),
        vertical:regions.map(()=>true),
        styles:regions.map(r=>r===belowCup?0:r===later?23:22),
      },
      canvas:{width:1140,height:2442,clearRect(){},
        strokeText(t){outlines.push(t);},fillText(t,x,y){ink.push({t,x,y,color:this.fillStyle});}}
    });
    page.draw();
    assert.equal(ink.map(p=>p.t).join('').replaceAll('︙','…'),inBubble.text+later.text);
    assert.ok(ink.slice(0,-2).every(p=>p.x>989 && p.y>=460 && p.y<565 && p.color==='#151515'));
    assert.ok(ink.slice(-2).every(p=>p.color==='#FAFAFA'));
    assert.equal(outlines.length,0);
    assert.deepEqual(regions,original);
    // Reusing the same patch for a same-length replacement must not reuse a suppression decision.
    page.regions=regions.map(r=>r===belowCup ? {...r,text:'云'.repeat(r.text.length)} : r);
    page.draw();
    assert.equal(outlines.join(''),'云'.repeat(belowCup.text.length));
  }
});

test('OCR-only fallback hides a near duplicate without changing paid text or requiring a kind', () => {
  const { distinctFineRegions } = runtime();
  const rows = [belowCup,inBubble].map(r=>({...r,kind:undefined}));
  const aligned = align(rows,[{...inBubble,text:'どうぞ、飲み終わったら仕事に戻ってください'}],1140/1521);
  assert.equal(aligned[1].anchored,true);
  assert.equal(aligned[0].anchored,false);
  const visible = distinctFineRegions(aligned);
  assert.equal(visible[0].text,'');
  assert.equal(visible[1].text,inBubble.text);
  assert.equal(aligned[0].text,belowCup.text);
  assert.equal(rows[0].text,belowCup.text);
});

test('coincident repeats cannot displace a label, even without an OCR result', () => {
  const { distinctFineRegions } = runtime();
  const duplicate = {...inBubble, x:inBubble.x-.002, text:inBubble.text.replaceAll('……','\n')};
  const rows = distinctFineRegions([inBubble,duplicate,inBubble]);
  assert.deepEqual(structuredClone(mangaLabels(rows,1,600,600)),
    structuredClone(mangaLabels([inBubble],1,600,600)));
  assert.equal(distinctFineRegions([{...inBubble,text:'嗯'},{...inBubble,text:'嗯'}])[1].text,'');
});

test('separate verified balloons, uncertain neighbours, sound effects and changed facts survive', () => {
  const { distinctFineRegions } = runtime();
  const fixed = {...inBubble,anchored:true};
  const keep = (first,second) => {
    const pair = [first,second];
    assert.equal(distinctFineRegions(pair),pair);
  };
  keep(fixed,{...belowCup,anchored:true});
  keep(fixed,{...belowCup,anchored:true,text:fixed.text});
  keep(inBubble,belowCup);
  keep(fixed,{...belowCup,x:.25,y:.65,text:fixed.text});
  keep(fixed,{...belowCup,kind:'caption'});
  for (const kind of ['effect','title']) keep({...fixed,kind},{...belowCup,kind});
  keep({...fixed,text:'是的'},{...belowCup,text:'是的'});
  for (const [a,b] of [['3','4'],['三','四'],['不',''],['哥哥','姐姐']]) {
    const sentence = s=>'喝完就回去工作吧我还有事今天'+s+'能出门';
    keep({...fixed,text:sentence(a)},{...belowCup,text:sentence(b)});
  }
});

test('overlap cannot flip two neighbouring Japanese balloons to horizontal', () => {
  const rows = [box(.1, .1, .15, .25), box(.1, .25, .15, .25)];
  assert.ok(mangaLabels(rows, 1, 500, 500).every(label => label.runs.length < 7));
  const labels = mangaLabels(align(rows), 1, 500, 500);
  assert.equal(labels.length, 2);
  for (const { runs } of labels) {
    assert.equal(runs.length, 7);
    assert.ok(runs[0].x > runs.at(-1).x);
    for (let i = 1; i < runs.length; i++) {
      assert.ok(runs[i].x < runs[i - 1].x || (runs[i].x === runs[i - 1].x && runs[i].y > runs[i - 1].y));
    }
  }
});

test('explicit Japanese dialogue stays upright even in a wide box, titles and narration keep rows', () => {
  for (const kind of ['caption', 'title', 'dialogue']) {
    const region = kind === 'dialogue' ? box(.05, .2, .9, .08, '等一下！', kind) :
      box(.4, .05, .1, .9, '第二天早上', kind);
    const [row] = align([region], [{ ...region, vertical: kind !== 'dialogue' }]);
    const [label] = mangaLabels([row], 1, 500, 500);
    assert.equal(row.vertical, kind === 'dialogue');
    assert.equal(label.runs.map(r => r.text).join(''), row.vertical ? '等一下︕' : region.text);
    if (row.vertical) {
      assert.equal(label.runs[0].x, label.runs[1].x);
      assert.ok(label.runs[0].y < label.runs[1].y);
    } else assert.ok(label.runs.every(r => r.text.length > 1));
  }
});

test('legacy Japanese pages use uncropped proportions and OCR direction, effects follow the source', () => {
  const square = box(.1, .1, .2, .2);
  const strip = box(.1, .6, .75, .1);
  for (const lang of ['日文', '日本語', 'ja-JP', 'Japanese', 'JPN']) {
    assert.deepEqual(Array.from(align([square, strip], [], .75, lang), r => r.vertical), [true, false]);
  }
  assert.equal(align([strip], [{ ...strip, vertical: true }])[0].vertical, true);
  assert.equal(align([square], [], 1, 'English')[0].vertical, false);
  assert.equal(align([square], [{ ...square, text: 'あ' }], 1, '')[0].vertical, true);
  assert.equal(align([{ ...square, kind: 'effect' }])[0].vertical, false);
  assert.equal(align([square], [], 2.5)[0].vertical, false);
});

test('vertical punctuation is display-only and a short reply stays in one column', () => {
  const row = Object.freeze(box(.1, .1, .8, .8, '「等一下…」', 'dialogue'));
  const [label] = mangaLabels(align([row]), 1, 460, 460);
  assert.equal(label.runs.map(r => r.text).join(''), '﹁等一下︙﹂');
  assert.equal(new Set(label.runs.map(r => r.x)).size, 1);
  assert.equal(row.text, '「等一下…」');
  close(label.size, 460 / 44);
});

test('displaced dialogue and narration recover separate OCR blocks even with no intersection', () => {
  const piece = (cx, cy, w, h, text, kind) =>
    box((cx - w / 2) / 1140, (cy - h / 2 - 460) / 1521, w / 1140, h / 1521, text, kind);
  const targets = [
    piece(222,654,78,122,'咦？','dialogue'),
    piece(895,640,165,260,'唉……每天早上都手忙脚乱','dialogue'),
    piece(679,1104,150,300,'接下来是新闻。受持续上涨影响，最近米价……','caption'),
    piece(962,1076,218,247,'糟了，又把便当忘了……真是没办法','dialogue'),
    piece(260,1354,98,182,'不是……开着来着？','dialogue')
  ];
  const origin = [[159,603,18,60,3],[844,597,93,139,16],[441,1080,93,135,23],
    [1058,1048,125,159,22],[273,1356,74,188,19]];
  const anchors = origin.map(([x,y,w,h,n]) => ({...piece(x,y,w,h,'あ'.repeat(n)), vertical:true}));
  const corrected = align(targets, anchors.reverse(), 1140 / 1521);
  const labels = mangaLabels(corrected,1140 / 1521,1140,2442);
  assert.equal(labels.length,5);
  labels.forEach(({mask, runs, size}, i) => {
    close(mask.x + mask.width / 2, origin[i][0]);
    close(mask.y + mask.height / 2, origin[i][1] + 0.5);
    assert.equal(corrected[i].text, targets[i].text);
    assert.equal(corrected[i].vertical, i !== 2);
    assert.ok(corrected[i].anchored);
    assert.ok(size <= 1140/44);
    assert.ok(runs.every(r => Math.abs(r.x - origin[i][0]) <= mask.width / 2));
  });
});

test('a distant box needs an unambiguous match and cannot take a locked anchor or an effect', () => {
  const a = box(.48,.2,.1,.12);
  const left = box(.3,.2,.1,.12);
  const right = box(.66,.2,.1,.12);
  assert.equal(align([a], [left,right])[0].anchored, false);
  assert.equal(align([a,left], [left])[0].anchored,false);
  assert.equal(align([{...a,kind:'effect'}], [left])[0].anchored,false);
  assert.equal(align([a], [{...left,y:.4}])[0].anchored,false);
});

test('reversed OCR order corrects positions by overlap without copying its text or mutating paid data', () => {
  const rows = [Object.freeze(box(.1, .1, .16, .22, '甲')), Object.freeze(box(.7, .1, .16, .22, '乙'))];
  const source = [box(.735, .12, .12, .18, 'かな'), box(.135, .12, .12, .18, '文字')];
  const geo = fineGeometry(source);
  assert.ok(geo.kana && geo.boxes.every(b => !b.text));
  const result = alignFineRegions(rows, geo, .7, '');
  assert.deepEqual(Array.from(result, b => b.text), ['甲', '乙']);
  close(result[0].x, .131);
  close(result[1].x, .731);
  close(result[0].width, .128);
  close(result[1].height, .188);
  assert.equal(rows[0].x, .1);
});

test('ambiguous, tiny, invalid and unrelated anchors never move a translation', () => {
  const a = box(.3, .3, .2, .2);
  const b = box(.31, .3, .2, .2);
  for (const ocr of [[], [box(.3, .3, .02, .02)], [box(.7, .3, .2, .2)], [box(NaN, 0, .2, .1)], [a, b]]) {
    const [row] = align([a], ocr);
    assert.equal(row.x, a.x);
    assert.equal(row.width, a.width);
  }
  const shared = align([a, b], [box(.305, .3, .2, .2)]);
  assert.equal(shared[0].x, a.x);
  assert.equal(shared[1].x, b.x);
});

test('only adjacent vertical columns with one owner are combined, independent balloons stay separate', () => {
  const columns = [.1, .16].map(x => ({ ...box(x, .11, .05, .18), vertical: true }));
  const [one] = align([box(.09, .1, .14, .2)], columns);
  close(one.x, .096);
  close(one.width, .118);
  const two = align(columns, columns);
  close(two[0].width, .056);
  close(two[1].x, .157);
  assert.equal(columns[0].width, .05);
});

test('the original page is aligned before viewport cropping and letterboxing', () => {
  const rows = align([box(.25, .3, .25, .25)], [box(.29, .32, .2, .2)], .5);
  const crop = { left: .25, top: .25, width: .5, height: .5 };
  const [label] = mangaLabels(rows, .5, 600, 400, crop);
  close(label.mask.x, 200 + (.286 - .25) * 400);
  close(label.mask.y, (.316 - .25) * 800);
  close(label.mask.width, .208 * 400);
  close(label.mask.height, .208 * 800);
});

const tick = () => new Promise(resolve => setImmediate(resolve));
const file = 'file:///files/page.jpg';
const visible = () => true;
const anchor = box(.12, .12, .18, .18, 'かな');

test('complete local geometry is reused, partial caches require fresh OCR and raw text is discarded', async () => {
  let scans = 0;
  const { fineAnchors } = runtime({
    fileIo: { accessSync: () => true },
    mangaImageKey: async uri => uri,
    readMangaCache: async (dir, key) => ({ regions: [anchor], partial: key !== file }),
    recognizeFineAnchors: async () => { scans++; return [anchor]; }
  });
  const hit = await fineAnchors.load('page', file, '/files', visible);
  assert.equal(scans, 0);
  assert.equal(hit.boxes[0].text, '');
  assert.equal(fineAnchors.peek('page'), hit);
  const partial = await fineAnchors.load('partial', 'file://docs/page.jpg', '/files', visible);
  assert.equal(scans, 1);
  assert.equal(partial.boxes[0].text, '');
  assert.equal(await fineAnchors.load('partial', 'file://docs/page.jpg', '/files', visible), partial);
  assert.equal(scans, 1);
  assert.equal(await fineAnchors.load('remote', 'https://example.org/1.jpg', '', visible), undefined);
  assert.equal(await fineAnchors.load('hidden', file, '', () => false), undefined);
  assert.equal(scans, 1);
});

test('the OCR queue serializes spreads, drops offscreen work and recovers from errors', async () => {
  let release;
  let firstVisible = true;
  const scans = [];
  const { fineAnchors } = runtime({
    recognizeFineAnchors: async uri => {
      scans.push(uri);
      if (uri === file) await new Promise(resolve => { release = resolve; });
      if (uri.endsWith('bad')) throw Error('unavailable');
      return [anchor];
    }
  });
  const first = fineAnchors.load('first', file, '', () => firstVisible);
  const stale = fineAnchors.load('stale', file + 'old', '', () => firstVisible);
  const error = fineAnchors.load('bad', file + 'bad', '', visible);
  const last = fineAnchors.load('good', file + 'good', '', visible);
  await tick();
  assert.deepEqual(scans, [file]);
  firstVisible = false;
  release();
  assert.equal(await first, undefined);
  assert.equal(await stale, undefined);
  assert.equal(await error, undefined);
  assert.ok((await last).kana);
  assert.deepEqual(scans, [file, file + 'bad', file + 'good']);
  for (const key of ['first', 'stale', 'bad']) assert.equal(fineAnchors.peek(key), undefined);
});

test('only the last 24 recently used geometries stay in memory', async () => {
  const { fineAnchors } = runtime({ recognizeFineAnchors: async () => [anchor] });
  for (let i = 0; i < 24; i++) await fineAnchors.load(String(i), file + i, '', visible);
  assert.ok(fineAnchors.peek('0'));
  await fineAnchors.load('24', file + 24, '', visible);
  assert.ok(fineAnchors.peek('0'));
  assert.equal(fineAnchors.peek('1'), undefined);
});

test('a late OCR result cannot replace the current page or draw over offline translations', async () => {
  const scans = [];
  const timers = new Map();
  const requests = [];
  let id = 0;
  const { Overlay, fineAnchors } = runtime({
    setTimeout: fn => { timers.set(++id, fn); return id; }, clearTimeout: n => timers.delete(n),
    loadMangaBackdrop: async (uri, rows, visible, tone, resolve) => {
      const layout = await resolve(1);
      if (visible()) scans.push([uri, layout.rows[0].x]);
    },
    recognizeFineAnchors: uri => new Promise(resolve => requests.push({ uri, resolve }))
  });
  const slot = Object.assign(new Overlay(), {
    finePage: 'book/2/1', sourceUri: file, language: '日语', aspect: 1,
    regions: [box(.1, .1, .2, .2)],
    canvas: { width: 500, height: 500, clearRect() {}, strokeText() {}, fillText() {} }
  });
  slot.aboutToAppear();
  assert.equal(slot.resolvedRegions(1)[0].x, .1);
  timers.get(id)();
  await tick();
  assert.equal(requests.length, 1);
  slot.finePage = 'book/2/2';
  slot.sourceUri = file + '2';
  slot.regions = [box(.5, .1, .2, .2)];
  slot.changePage();
  timers.get(id)();
  requests[0].resolve([anchor]);
  await tick();
  assert.equal(slot.resolvedRegions(1)[0].x, .5);
  assert.equal(fineAnchors.peek('book/2/1|' + file), undefined);
  assert.equal(requests[1].uri, file + '2');
  requests[1].resolve([{ ...anchor, x: .53 }]);
  await tick();
  close(slot.resolvedRegions(1)[0].x, .526);
  assert.deepEqual(scans, [[file + '2', .526]]);
  slot.finePage = '';
  slot.changePage();
  assert.equal(slot.resolvedRegions(1)[0].x, .5);
  assert.equal(timers.size, 1);
  slot.finePage = 'book/2/3';
  slot.changePage();
  slot.aboutToDisappear();
  assert.equal(timers.size, 0);
  assert.equal(requests.length, 2);
});

test('a late repair is released on page change, a crop reuses it, tone changes invalidate it', async () => {
  const timers = new Map();
  const requests = [];
  const released = [];
  const drawn = [];
  let next = 0;
  const { Overlay } = runtime({
    setTimeout: (f, ms) => { timers.set(++next, { f, ms }); return next; },
    clearTimeout: n => timers.delete(n),
    loadMangaBackdrop: (uri, rows, visible, tone) =>
      new Promise(resolve => requests.push({ uri, rows, visible, tone, resolve })),
    releaseReaderMap: bitmap => released.push(bitmap)
  });
  const fire = ms => {
    const [id, timer] = [...timers].find(([id, entry]) => entry.ms === ms);
    timers.delete(id);
    timer.f();
  };
  const slot = Object.assign(new Overlay(), {
    finePage: '', sourceUri: file, aspect: 1, regions: [box(.2, .1, .2, .2)],
    viewBrightness: 0, viewContrast: 0, viewExposure: 0,
    canvas: { width: 300, height: 500, clearRect() {}, save() {}, beginPath() {}, rect() {}, clip() {}, restore() {},
      drawImage: bitmap => drawn.push(bitmap), strokeText() {}, fillText() {} }
  });
  slot.aboutToAppear();
  fire(180);
  slot.sourceUri = file + '2';
  slot.changePage();
  fire(180);
  assert.equal(requests[0].visible(), false);
  requests[0].resolve({ bitmap: 'stale', styles: [6] });
  await tick();
  assert.deepEqual(drawn, []);
  assert.deepEqual(released, ['stale']);
  assert.equal(requests[1].visible(), true);
  requests[1].resolve({ bitmap: 'current', styles: [6] });
  await tick();
  slot.crop = { left: .1, top: 0, width: .8, height: 1 };
  slot.draw();
  slot.regions = [{ ...slot.regions[0], text: '文字变化' }];
  slot.changePage();
  assert.deepEqual(drawn, ['current', 'current', 'current']);
  assert.equal(timers.size, 0);
  slot.viewBrightness = 25;
  slot.changePage();
  fire(200);
  fire(180);
  assert.deepEqual(released, ['stale', 'current']);
  assert.deepEqual(Array.from(requests[2].tone), [25, 0, 0]);
  slot.aboutToDisappear();
  requests[2].resolve({ bitmap: 'late', styles: [6] });
  await tick();
  assert.deepEqual(released, ['stale', 'current', 'late']);
  assert.equal(drawn.length, 3);
});
