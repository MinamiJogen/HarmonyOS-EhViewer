import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';
import vm from 'node:vm';

const read = name => readFileSync(new URL('../entry/src/main/ets/reader/translation/' + name + '.ets', import.meta.url), 'utf8');
const source = read('MangaTypeset').replace(/^import .*$/gm, '').replace(/^export /gm, '');
const overlay = read('MangaOverlay');
const draw = overlay.slice(overlay.indexOf('  private draw('), overlay.indexOf('  build()'));
const { mangaLabels, Overlay } = vm.runInNewContext(stripTypeScriptTypes(`
  ${source}
  class Overlay {
    ${draw}
  }
  ({ mangaLabels, Overlay })
`));
const box = (text, x = 0, y = 0, width = 1, height = 1) => ({ x, y, width, height, text });
const textOf = label => label.runs.map(run => run.text).join('');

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

test('redrawing clears the previous page and paints all masks before lettering', () => {
  const events = [];
  const page = Object.assign(new Overlay(), {
    aspect: 1, regions: [box('一', 0, 0, 1, 0.6), box('二', 0, 0.4, 1, 0.6)],
    canvas: {
      width: 320, height: 640, clearRect: () => events.push('clear'),
      fillRect: () => events.push('mask'), fillText: (text, x, y) => events.push([text, y])
    }
  });
  page.draw();
  page.regions = [];
  page.draw();
  assert.deepEqual(events, ['clear', 'mask', 'mask', ['一', 240], ['二', 400], 'clear']);
});
