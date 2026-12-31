import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../entry/src/main/ets/reader/translation/' + name + '.ets', import.meta.url), 'utf8');
const source = read('MangaTypeset').replace(/^import .*$/gm, '').replace(/^export /gm, '');
const overlay = read('MangaOverlay');
const draw = overlay.slice(overlay.indexOf('  private resolvedRegions('), overlay.indexOf('  build()'));
const { mangaLabels, Overlay } = vm.runInNewContext(stripTypeScriptTypes(`
  ${source}
  class Overlay {
    mounted = true; canvasReady = true;
    ${draw}
  }
  ({ mangaLabels, Overlay })
`));
const box = (text, x = 0, y = 0, width = 1, height = 1) => ({ x, y, width, height, text });
const textOf = label => label.runs.map(run => run.text).join('');

// Execute the page selection and the overlay modifiers exactly as the slot
// would, with a recording replacement for the ArkUI canvas component.
const view = readFileSync(new URL('../entry/src/main/ets/pages/reader/ReaderPage.ets', import.meta.url), 'utf8');
const session = read('MangaSession');
const pageClass = session.slice(session.indexOf('export class MangaPage'), session.indexOf('const MAX_BLOCKS'))
  .replace('export class', 'class');
const match = view.slice(view.indexOf('  private translatedRegions('), view.indexOf('  @Builder\n  private LoadingState('));
const render = view.slice(view.indexOf('      if (this.imageReady && this.selected && this.translatedRegions()'),
  view.indexOf('      if (this.enhancementStatus && !this.translating)'));
const { Slot, MangaPage } = vm.runInNewContext(stripTypeScriptTypes(`
  ${pageClass}
  class Slot {
    fineRegions = [];
    ${match}
    render() {
      let result;
      const MangaOverlay = props => {
        result = { ...props };
        const api = {
          width: () => api,
          height: value => { result.height = value; return api; },
          scale: value => { result.scale = value; return api; },
          translate: value => { result.offset = value; return api; },
          hitTestBehavior: value => { result.hit = value; return api; }
        };
        return api;
      };
      ${render}
      return result;
    }
  }
  ({ Slot, MangaPage })
`), { HitTestMode: { None: 'none' } });

test('a reversed spread selects translations by physical page, source generation and URL', () => {
  const a = new MangaPage(4, 2, 'file://a', [box('甲')]);
  const b = new MangaPage(5, 2, 'file://b', [box('乙')]);
  const view = Object.assign(new Slot(), {
    imageReady: true, selected: true, translations: [b, a], imageUrl: a.uri,
    page: { pageIndex: 4, generation: 2 }, layout: { continuous: false },
    zoom: { scale: 2, x: 64, y: -30 }, shape: 0.75
  });
  const right = view.render();
  assert.equal(right.regions, a.regions);
  assert.deepEqual({ ...right.scale }, { x: 2, y: 2 });
  assert.deepEqual({ ...right.offset }, { x: 64, y: -30 });
  assert.equal(right.hit, 'none');
  view.page.pageIndex = 5;
  assert.equal(view.render(), undefined);
  view.imageUrl = b.uri;
  assert.equal(view.render().regions, b.regions);
  view.fineRegions = [box('精翻')];
  assert.equal(view.render().regions, view.fineRegions);
  view.fineRegions = [];
  assert.equal(view.render().regions, b.regions);
  view.page.generation++;
  assert.equal(view.render(), undefined);
  view.page.generation--;
  view.selected = false;
  assert.equal(view.render(), undefined);
  view.selected = true;
  view.translations = [];
  assert.equal(view.render(), undefined);
});

test('a continuous row uses shared zoom and pan without stretching its translated text', () => {
  const crop = { left: 0.125, top: 0.0625, width: 0.75, height: 0.875 };
  const row = Object.assign(new Slot(), {
    imageReady: true, selected: true, imageUrl: 'file://page',
    translations: [new MangaPage(1, 4, 'file://page', [box('读', 0.5, 0.5, 0.25, 0.125)])],
    page: { pageIndex: 1, generation: 4 }, layout: { continuous: true },
    sharedZoom: 2.5, slideX: -34, viewport: 300, shape: 0.5, artCrop: crop
  });
  const overlay = row.render();
  assert.equal(overlay.fill, true);
  assert.equal(overlay.crop, crop);
  assert.equal(overlay.sourceUri, row.imageUrl);
  row.translations = [];
  row.fineRegions = [box('精翻')];
  const fine = row.render();
  assert.equal(fine.regions, row.fineRegions);
  assert.equal(fine.sourceUri, row.imageUrl);
  assert.equal(fine.crop, crop);
  assert.deepEqual(fine.scale, overlay.scale);
  assert.deepEqual(fine.offset, overlay.offset);
  assert.equal(overlay.scale.x, overlay.scale.y);
  assert.equal(overlay.scale.y * overlay.height, 1500);
  assert.deepEqual({ ...overlay.offset }, { x: -34, y: 0 });
  const images = [];
  const text = [];
  Object.assign(new Overlay(), overlay, { backdrop: { bitmap: {}, styles: [6] }, canvas: {
    width: 300, height: overlay.height, clearRect() {}, save() {}, beginPath() {}, restore() {}, clip() {}, rect() {},
    drawImage: (map, ...args) => images.push(args), fillText: (...args) => text.push(args)
  } }).draw();
  const [left, top, w, h] = images[0];
  const [x, y, width, height] = [left + w * .5, top + h * .5, w * .25, h * .125];
  assert.ok(Math.abs(text[0][1] - (x + width / 2)) < 1e-6);
  assert.ok(Math.abs(text[0][2] - (y + height / 2)) < 1e-6);
  assert.equal((x - row.viewport / 2) * overlay.scale.x + row.viewport / 2 + overlay.offset.x, 116);
  assert.equal(y * overlay.scale.y, 750);
  assert.ok(Math.abs(width * overlay.scale.x - 250) < 1e-6);
  assert.ok(Math.abs(height * overlay.scale.y - 1500 / 7) < 1e-6);
});

test('partly cropped boxes clip at the visible image and never mask its letterboxing', () => {
  const crop = { left: 0.125, top: 0.25, width: 0.5, height: 0.5 };
  const labels = mangaLabels([box('外', 0, 0, 0.1, 0.1), box('内', 0, 0, 0.375, 0.5)], 0.5, 600, 400, crop);
  assert.equal(labels.length, 1);
  assert.deepEqual({ ...labels[0].mask }, box('内', 200, 0, 100, 200));
});

test('contain maps the same normalized text box through letterboxing and rotation', () => {
  const region = box('翻译', 0.25, 0.5, 0.5, 0.25);
  const frame = (w, h) => ({ ...mangaLabels([region], 0.5, w, h)[0].mask });
  assert.deepEqual(frame(400, 1000), box('翻译', 100, 500, 200, 200));
  assert.deepEqual(frame(1000, 400), box('翻译', 450, 200, 100, 100));
});

test('unready dimensions and invalid or blank regions never mask the image', () => {
  const regions = [box('甲', 1.1), box('乙', NaN), box('丙', 0, 0, -0.5), box('  '), box('丁', -0.5, 0.75)];
  assert.equal(mangaLabels(regions, 0, 200, 200).length, 0);
  assert.equal(mangaLabels(regions, 1, 0, 200).length, 0);
  const labels = mangaLabels(regions, 1, 200, 200);
  assert.equal(labels.length, 1);
  assert.deepEqual({ ...labels[0].mask }, box('丁', 0, 150, 100, 50));
});

test('vertical columns flow downwards and right to left, without splitting supplementary glyphs', () => {
  const text = '一二三四五六七八九十𠮷！';
  const [label] = mangaLabels([box(text)], 0.5, 200, 400);
  assert.equal(textOf(label), text);
  assert.equal(label.runs.length, Array.from(text).length);
  assert.ok(label.runs[0].x > label.runs.at(-1).x);
  for (let i = 1; i < label.runs.length; i++) {
    const prev = label.runs[i - 1];
    const next = label.runs[i];
    assert.ok(next.x < prev.x || (next.x === prev.x && next.y > prev.y));
  }
});

test('long translations reflow inside the mask with no ellipsis or discarded glyphs', () => {
  const text = '真的是这样吗？（我也想知道）'.repeat(13);
  for (const aspect of [0.12, 0.5, 1, 1.2, 2, 7]) {
    const [label] = mangaLabels([box(text)], aspect, 320, 640);
    const { mask, size, runs } = label;
    assert.equal(textOf(label), text);
    assert.ok(runs.length > 1 && size > 0);
    for (const run of runs) {
      assert.ok(run.x - run.maxWidth / 2 >= mask.x && run.x + run.maxWidth / 2 <= mask.x + mask.width);
      assert.ok(run.y - size / 2 >= mask.y && run.y + size / 2 <= mask.y + mask.height);
    }
  }
});

test('adjacent captions share overlapping space without changing the supplied OCR boxes', () => {
  const one = Object.freeze(box('一', 0, 0, 0.6));
  const two = Object.freeze(box('二', 0.4, 0, 0.6));
  const [a, b] = mangaLabels([one, two], 2, 400, 200);
  assert.equal(a.mask.width, 240);
  assert.equal(b.mask.x, 160);
  assert.ok(a.runs[0].x + a.runs[0].maxWidth / 2 <= b.runs[0].x - b.runs[0].maxWidth / 2);
});

test('fallback draws outlines behind the text without any opaque boxes and clears a previous page', () => {
  const events = [];
  const page = Object.assign(new Overlay(), {
    aspect: 1, regions: [box('一', 0, 0, 1, 0.6), box('二', 0, 0.4, 1, 0.6)],
    canvas: {
      width: 320, height: 640, clearRect: () => events.push('clear'),
      strokeText: () => events.push('outline'), fillText: (text, x, y) => events.push([text, y])
    }
  });
  page.draw();
  page.regions = [];
  page.draw();
  assert.deepEqual(events, ['clear', 'outline', 'outline', ['一', 240], ['二', 400], 'clear']);
});

test('the patch clips to the contained image, cropped labels keep the correct ink style', () => {
  const events = [];
  const bitmap = {};
  const page = Object.assign(new Overlay(), {
    aspect: .5, regions: [box('外', 0, 0, .1, .1), box('内', .25, .25, .25, .25)],
    crop: { left: .125, top: .25, width: .5, height: .5 }, backdrop: { bitmap, styles: [0, 7] },
    canvas: {
      width: 600, height: 400, clearRect() {}, save() {}, restore: () => events.push('restore'),
      beginPath() {}, rect: (...args) => events.push(args), clip: () => events.push('clip'),
      drawImage: (...args) => events.push(args), fillText(s) { events.push([s, this.fillStyle]); }
    }
  });
  page.draw();
  assert.deepEqual(events, [[200, 0, 200, 400], 'clip', [bitmap, 150, -200, 400, 800], 'restore', ['内', '#FAFAFA']]);
  page.canvas.drawImage = () => { throw Error('not available'); };
  page.canvas.strokeText = () => events.push('stroke');
  page.draw();
  assert.deepEqual(events.slice(-3), ['restore', 'stroke', ['内', '#151515']]);
});

test('Chinese line breaks and invisible spaces take no cells, English words retain a separator', () => {
  const original = Object.freeze({...box(' 受\r\n影 响　，\u200B最\u2060近  的\t米价…… '),vertical:true});
  const [label] = mangaLabels([original],.75,1140,2442);
  assert.equal(textOf(label),'受影响︐最近的米价︙︙');
  assert.ok(label.runs.every(run => run.text.trim()));
  assert.ok(original.text.includes('\n'));
  const [mixed] = mangaLabels([{...original,text:'今天　New   York\n来的人'}],.75,1140,2442);
  assert.equal(textOf(mixed),'今天New York来的人');
  const [latin] = mangaLabels([box('We see\n   the light')],1,320,320);
  assert.equal(textOf(latin),'We see the light');
});

test('upright comma and full stop use less space than an ideograph without dropping punctuation', () => {
  const [label] = mangaLabels([{...box('糟了，又把便当忘了。'),vertical:true}],.75,1140,2442);
  assert.equal(textOf(label),'糟了︐又把便当忘了︒');
  const y = label.runs.map(run => run.y);
  const normal = y[1]-y[0];
  assert.ok(y[3]-y[1] < normal * 1.5 && y[3]-y[1] > normal);
});
